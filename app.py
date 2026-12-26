#!/usr/bin/env python3
"""Frame Studio: localhost-first UI, disk-persistent queue, Blender and Comfy workers."""
import argparse, copy, json, mimetypes, re, shutil, threading, time, traceback, os, sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit, unquote, parse_qs
import engine as E
import project_data as P
import vcp_target as V
import character_viewer as C
import character_lab as L
from zipfile import BadZipFile

def parse(argv=None):
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--host',default='127.0.0.1');p.add_argument('--port',type=int,default=8766)
    p.add_argument('--data',type=Path,default=P.default_data())
    p.add_argument('--character-data',type=Path,default=C.default_root(),help='Local character pilot trial and reference root')
    p.add_argument('--extraction-debug',action='store_true',default=os.environ.get('FRAME_STUDIO_EXTRACTION_DEBUG','').lower() in ('1','true','yes'),help='Enable temporary SAM3D extraction comparisons')
    p.add_argument('--import-project',type=Path,help='Import v0.1 ZIP or extracted project and exit')
    p.add_argument('--comfy-url',default=os.environ.get('FRAME_STUDIO_COMFY_URL','http://127.0.0.1:47960'))
    p.add_argument('--blender',default=os.environ.get('BLENDER','blender'))
    remote=p.add_mutually_exclusive_group()
    remote.add_argument('--ssh-target',default=os.environ.get('FRAME_STUDIO_SSH_TARGET'),help='OpenSSH host alias for remote Blender; omit for local')
    remote.add_argument('--vcp-target',nargs='?',const='active',default=os.environ.get('FRAME_STUDIO_VCP_TARGET'),help='Snapshot active or named VCP target on startup (default when flag supplied: active)')
    p.add_argument('--remote-blender',default=os.environ.get('FRAME_STUDIO_REMOTE_BLENDER','/opt/blender/blender'));p.add_argument('--device',choices=['CPU','CUDA','OPTIX'],default=None)
    p.add_argument('--threads',type=int,default=8)
    p.add_argument('--allow-host',action='append',default=[],help='Additional trusted HTTP Host name (e.g. private reverse proxy)')
    a=p.parse_args(argv)
    if a.ssh_target and a.vcp_target:p.error('Choose either --ssh-target or --vcp-target (including environment defaults)')
    a.vcp_snapshot=None
    a.ssh_args=()
    if a.vcp_target and not a.import_project:
        try:a.vcp_snapshot=V.snapshot(a.vcp_target)
        except ValueError as e:p.error(str(e))
        a.ssh_args=a.vcp_snapshot.ssh
    if a.ssh_target and (a.ssh_target.startswith('-') or not re.fullmatch(r'[a-zA-Z0-9_.@:-]+',a.ssh_target)):p.error('Invalid SSH host alias')
    if a.ssh_target:a.ssh_args=(a.ssh_target,)
    a.device=a.device or ('OPTIX' if a.ssh_args else 'CPU');a.data=a.data.expanduser().resolve()
    return a
def backend_label(a):
    pinned=getattr(a,'vcp_snapshot',None)
    return pinned.label if pinned else ('SSH '+a.ssh_target if a.ssh_target else 'Local '+a.blender)

class Studio:
    def __init__(self,args,start=True):
        self.args=args;self.root=args.data;self.root.mkdir(parents=True,exist_ok=True);self.jobsroot=self.root/'jobs';self.jobsroot.mkdir(exist_ok=True)
        self.path=self.root/'state.json';self.lock=threading.RLock();self.signal=threading.Event()
        self.state=json.loads(self.path.read_text()) if self.path.exists() else {'shots':None,'jobs':[]}
        self.project=self.root/'project';self.browser_assets=P.load_assets(self.project)
        self.comfy=E.Comfy(args.comfy_url,self.project);self.scene_hash=E.sha(self.project/'scene/spa_v24.blend')
        self.scenes=self.root/'scenes';self.scenes.mkdir(exist_ok=True)
        scene_file=self.scenes/(self.scene_hash+'.blend')
        if not scene_file.exists():E.atomic(scene_file,(self.project/'scene/spa_v24.blend').read_bytes())
        for j in self.state['jobs']:
            if j['status'] in E.ACTIVE and j['status']!='Queued':
                if j.get('prompt_id'): j['status']='Queued'
                else:j['status']='Interrupted';j['error']='Local service stopped before a confirmed Comfy submission; review logs and retry.'
        self.save()
        self.extraction_debug=None
        if getattr(args,'extraction_debug',False):
            from extraction_debug import Debug
            self.extraction_debug=Debug(args.character_data,args.comfy_url,
                args.vcp_snapshot.public() if args.vcp_snapshot else None)
        if start:threading.Thread(target=self.work,daemon=True).start()
    def save(self):E.dump(self.path,self.state)
    def snapshot(self):
        with self.lock:return copy.deepcopy(self.state)
    def shots(self,shots):
        if not isinstance(shots,list) or len(shots)>500:raise ValueError('Invalid shots')
        for s in shots:E.validate_shot(s)
        if len({s['id'] for s in shots})!=len(shots):raise ValueError('Duplicate shot ID')
        with self.lock:self.state['shots']=shots;self.save()
    def reconcile(self,items):
        if not isinstance(items,list) or len(items)>500:raise ValueError('Invalid staged jobs')
        with self.lock:
            prev={j['id']:j for j in self.state['jobs']}
            staged=[];seen=set()
            for item in items:
                jid=item['id']
                if not re.fullmatch(r'job-[A-Za-z0-9_-]{1,140}',jid) or jid in seen:raise ValueError('Invalid job ID')
                seen.add(jid)
                if jid in prev and prev[jid]['status']!='Staged':continue
                s=item['shot'];E.validate_shot(s)
                if jid in prev:s=prev[jid]['shot'] # immutable capture
                p=item['preset'];o=item.get('output','');dims=E.dimensions(s,p,o)
                prompt=item.get('prompt',E.default_prompt(s,self.project));seed=item.get('seed',42)
                if not isinstance(prompt,str) or len(prompt)>20000 or not prompt.strip():raise ValueError('Invalid prompt')
                if type(seed) is not int or not 0<=seed<=2**53-1:raise ValueError('Invalid seed')
                staged.append({'id':jid,'shot':s,'preset':p,'output':o,'dimensions':dims,'prompt':prompt,'seed':seed,'status':'Staged','scene_sha256':prev.get(jid,{}).get('scene_sha256',self.scene_hash)})
            self.state['jobs']=[j for j in self.state['jobs'] if j['status']!='Staged']+staged;self.save()
            return self.snapshot()
    def run(self):
        with self.lock:
            for j in self.state['jobs']:
                if j['status']=='Staged':j['status']='Queued'
            self.save()
        self.signal.set()
    def action(self,jid,action):
        with self.lock:
            j=next((j for j in self.state['jobs'] if j['id']==jid),None)
            if j is None:raise ValueError('Unknown job')
            if action=='remove' and j['status'] in E.TERMINAL|{'Staged','Queued'}:
                
                if j['status']=='Completed':j['archived']=True # preserve plate links in explorer
                else:self.state['jobs'].remove(j)
            elif action=='resume' and j.get('prompt_id') and j['status'] in {'Failed','Interrupted'}:
                j['status']='Queued';j['error']=None;self.signal.set()
            elif ((action=='retry' and j['status'] in {'Failed','Interrupted'}) or
                  (action=='production' and j['status']=='Completed')):
                # New immutable entry avoids conflicting with previous Comfy IDs or artifacts.
                n=copy.deepcopy(j);n['id']='job-'+E.uuid.uuid4().hex;n['status']='Staged'
                if action=='production':
                    n.update(preset='Production plate',output='',dimensions=E.dimensions(n['shot'],'Production plate'))
                for k in ('error','prompt_id','artifacts','started','finished','archived','submitted_vcp_target'):n.pop(k,None)
                self.state['jobs'].append(n)
            else:raise ValueError('Action not available for this state')
            self.save()
    def update(self,jid,status,**kw):
        with self.lock:
            j=next(j for j in self.state['jobs'] if j['id']==jid)
            j.update(status=status,**kw);self.save()
    def check_submission_target(self,j):
        old=j.get('submitted_vcp_target')
        if not old:return # legacy/mode without VCP
        pinned=getattr(self.args,'vcp_snapshot',None)
        same=bool(pinned and old.get('endpoint')==pinned.endpoint and old.get('pod_id')==pinned.pod_id)
        if not same:
            raise RuntimeError(f"Prompt belongs to VCP target {old['name']} ({old['endpoint']}); reconnect its original tunnel and restart Frame Studio with that target, or stage a retry.")
    def work(self):
        while True:
            with self.lock:
                j=next((j for j in self.state['jobs'] if j['status']=='Queued'),None)
                if j:
                    j['status']='Submitted' if j.get('prompt_id') else 'Rendering';j['started']=time.time();self.save();j=copy.deepcopy(j)
            if not j:self.signal.wait(2);self.signal.clear();continue
            jid=j['id'];out=self.jobsroot/jid;out.mkdir(exist_ok=True)
            def update(status,error=None):self.update(jid,status,error=error)
            try:
                scene_file=self.scenes/(j['scene_sha256']+'.blend')
                if not scene_file.is_file() or E.sha(scene_file)!=j['scene_sha256']:raise RuntimeError('Saved scene snapshot missing or corrupt.')
                if not j.get('prompt_id'):
                    # Test local connection before spending GPU/CPU render time.
                    if j['preset']!='Blender draft':self.comfy.json('/system_stats',timeout=8)
                    spec={**j,'scene_file':str(scene_file),'camera':E.camera(j['shot'],*j['dimensions']),'samples':32 if j['preset']=='Production plate' else 8,'device':self.args.device,'threads':self.args.threads}
                    E.render(spec,out,self.args)
                    if j['preset']!='Blender draft':
                        update('Uploading');remote=self.comfy.upload(out/'geometry_edges.png')
                        pid=self.comfy.submit(out,spec,remote)
                        pinned=getattr(self.args,'vcp_snapshot',None)
                        self.update(jid,'Submitted',prompt_id=pid,submitted_vcp_target=pinned.public() if pinned else None)
                        j['prompt_id']=pid
                        j['submitted_vcp_target']=pinned.public() if pinned else None
                if j.get('prompt_id'):
                    self.check_submission_target(j)
                    self.comfy.retrieve(j['prompt_id'],out,j['dimensions'],update)
                artifacts={p.name:E.sha(p) for p in out.iterdir() if p.is_file() and not p.name.endswith(('.tmp','.tar')) and p.name!='artifacts.json'}
                E.dump(out/'artifacts.json',artifacts)
                self.update(jid,'Completed',error=None,artifacts=list(artifacts),finished=time.time())
            except Exception as e:
                (out/'error.log').write_text(traceback.format_exc())
                error=str(e)
                if len(error)>65536:error=error[:65536]+'\n[Truncated; see error.log for full details.]'
                self.update(jid,'Failed',error=error,finished=time.time(),artifacts=[p.name for p in out.iterdir() if p.is_file() and not p.name.endswith(('.tmp','.tar'))])
class Handler(BaseHTTPRequestHandler):
    server_version='FrameStudio/0.2'
    def reply(self,code,data,content='application/json'):
        if not isinstance(data,bytes):data=json.dumps(data,allow_nan=False).encode()
        self.send_response(code);self.send_header('Content-Type',content);self.send_header('Content-Length',str(len(data)));self.send_header('Cache-Control','no-store');self.send_header('X-Content-Type-Options','nosniff');self.end_headers()
        try:self.wfile.write(data)
        except BrokenPipeError:pass
    def file(self,p):
        if not p.is_file():self.reply(404,{'error':'Not found'});return
        self.send_response(200);self.send_header('Content-Type',mimetypes.guess_type(p.name)[0] or 'application/octet-stream');self.send_header('Content-Length',str(p.stat().st_size));self.send_header('X-Content-Type-Options','nosniff');self.end_headers()
        try:
            with p.open('rb') as f:shutil.copyfileobj(f,self.wfile)
        except BrokenPipeError:pass
    @property
    def studio(self):return self.server.studio
    def allowed_host(self):
        host=urlsplit('//'+self.headers.get('Host','')).hostname
        args=self.studio.args
        return host in {'localhost','127.0.0.1','::1',getattr(args,'host','127.0.0.1'),*getattr(args,'allow_host',[])}
    def do_GET(self):
        if not self.allowed_host():return self.reply(403,{'error':'Untrusted HTTP Host'})
        path=urlsplit(self.path).path
        if path=='/':return self.file(E.ROOT/'static/index.html')
        debug=getattr(self.studio,'extraction_debug',None)
        if debug:
            if path=='/extraction-debug':return self.file(E.ROOT/'static/extraction-debug.html')
            if path=='/extraction-debug.js':return self.file(E.ROOT/'static/extraction-debug.js')
            if path=='/api/extraction-debug':return self.reply(200,debug.catalog())
            if path.startswith('/extraction-assets/'):
                parts=unquote(path).split('/')
                if len(parts)==4:
                    p=debug.asset(parts[2],parts[3])
                    if p:return self.file(p)
                return self.reply(404,{'error':'Debug asset not found'})
        if path=='/characters':return self.file(E.ROOT/'static/characters.html')
        if path=='/character-stance.js':return self.file(E.ROOT/'static/character-stance.js')
        if path=='/character-rig.js':return self.file(E.ROOT/'static/character-rig.js')
        if path=='/character-lab.js':return self.file(E.ROOT/'static/character-lab.js')
        if path=='/character-viewer.js':return self.file(E.ROOT/'static/character-viewer.js')
        if path=='/characters.css':return self.file(E.ROOT/'static/characters.css')
        if path=='/api/character-lab':
            try:
                query=parse_qs(urlsplit(self.path).query)
                return self.reply(200,L.get(self.studio.args.character_data.expanduser(),query['trial'][0],query['pose'][0],getattr(self.studio,'project',None)))
            except (ValueError,KeyError,TypeError,IndexError,OSError) as e:return self.reply(400,{'error':str(e)})
        if path=='/api/characters':
            return self.reply(200,C.catalog(self.studio.args.character_data.expanduser()))
        if path.startswith('/character-assets/'):
            parts=unquote(path).split('/')
            if len(parts)==4:
                p=C.asset(self.studio.args.character_data.expanduser(),parts[2],parts[3])
                if p:return self.file(p)
            return self.reply(404,{'error':'Character asset not found'})
        if path.startswith('/character-vendor/'):
            p=C.vendor_file(unquote(path[len('/character-vendor/'):]))
            if p:return self.file(p)
            return self.reply(404,{'error':'Install the local character viewer dependency via npm ci'})
        if path=='/api/project':return self.reply(200,self.studio.browser_assets)
        if path=='/api/state':return self.reply(200,self.studio.snapshot())
        if path=='/api/health':
            a=self.studio.args
            try:self.studio.comfy.json('/system_stats',timeout=3);connected=True
            except Exception:connected=False
            return self.reply(200,{'comfy':connected,'url':a.comfy_url,'blender':backend_label(a),'device':a.device,'local_blender_available':bool(a.ssh_args or shutil.which(a.blender)),'vcp_target':a.vcp_snapshot.public() if a.vcp_snapshot else None})
        if path.startswith('/artifacts/'):
            seg=unquote(path).split('/')
            if len(seg)==4 and re.fullmatch(r'job-[A-Za-z0-9_-]{1,140}',seg[2]) and re.fullmatch(r'[A-Za-z0-9_.-]+',seg[3]) and not seg[3].startswith('.') and not seg[3].endswith(('.tmp','.tar')):
                return self.file(self.studio.jobsroot/seg[2]/seg[3])
        return self.reply(404,{'error':'Not found'})
    def do_POST(self):
        try:
            if not self.allowed_host():return self.reply(403,{'error':'Untrusted HTTP Host'})
            origin=self.headers.get('Origin')
            if origin and urlsplit(origin).netloc!=self.headers.get('Host'):return self.reply(403,{'error':'Cross-origin writes are not allowed'})
            if self.headers.get('Content-Type','').split(';')[0]!='application/json':return self.reply(415,{'error':'Expected JSON'})
            n=int(self.headers.get('Content-Length','0'))
            if not 0<n<=32*1024*1024:raise ValueError('Invalid body length')
            b=json.loads(self.rfile.read(n));path=urlsplit(self.path).path
            if path=='/api/extraction-debug':
                debug=getattr(self.studio,'extraction_debug',None)
                if debug:return self.reply(200,debug.action(b))
                return self.reply(404,{'error':'Extraction debug disabled'})
            if path=='/api/character-lab':return self.reply(200,L.save(self.studio.args.character_data.expanduser(),b))
            if path=='/api/shots':self.studio.shots(b['shots'])
            elif path=='/api/staged':return self.reply(200,self.studio.reconcile(b['jobs']))
            elif path=='/api/run':self.studio.run()
            elif path=='/api/job':self.studio.action(b['id'],b['action'])
            else:return self.reply(404,{'error':'Not found'})
            return self.reply(200,self.studio.snapshot())
        except (ValueError,KeyError,TypeError,IndexError) as e:return self.reply(400,{'error':str(e)})
        except Exception as e:return self.reply(500,{'error':str(e)})
    def log_message(self,*a):pass
def main():
    args=parse();args.data.mkdir(parents=True,exist_ok=True)
    lockfile=(args.data/'service.lock').open('a+b')
    try:
        import fcntl;fcntl.flock(lockfile,fcntl.LOCK_EX|fcntl.LOCK_NB)
    except BlockingIOError:raise SystemExit('Another Frame Studio service is using this data directory.')
    except ImportError:pass # Windows: use one instance per data directory
    try:
        if args.import_project:
            path=P.import_project(args.import_project,args.data)
            print(f'Project ready: {path}',flush=True)
            return
        studio=Studio(args)
    except (ValueError, OSError, KeyError, TypeError, BadZipFile) as e:
        raise SystemExit(f'Project setup: {e}') from e
    server=ThreadingHTTPServer((args.host,args.port),Handler);server.studio=studio
    print(f'Frame Studio: http://{args.host}:{args.port}\nLocal data: {args.data}\nComfyUI: {args.comfy_url}\nBlender: {backend_label(args)} ({args.device})',flush=True)
    try:server.serve_forever()
    except KeyboardInterrupt:pass
    finally:server.server_close()
if __name__=='__main__':main()

