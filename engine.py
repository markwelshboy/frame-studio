"""Local coordinator and exact geometry-edge pass generation."""
import hashlib, io, json, math, os, re, shlex, subprocess, tarfile, time, uuid
from pathlib import Path
from urllib.request import Request,urlopen
from urllib.error import HTTPError
from urllib.parse import urlencode
import numpy as np
from PIL import Image
ROOT=Path(__file__).resolve().parent
PRESETS={'Blender draft':512,'Qwen preview':512,'Production plate':2048}
ACTIVE={'Queued','Rendering','Uploading','Submitted','Waiting','Downloading'}
TERMINAL={'Completed','Failed','Interrupted'}
def atomic(path, data):
    path=Path(path); tmp=path.with_name(path.name+'.tmp'); tmp.write_bytes(data); os.replace(tmp,path)
def dump(path,obj):
    atomic(path,json.dumps(obj,indent=2,allow_nan=False).encode())
def sha(path):
    with open(path,'rb') as f:return hashlib.file_digest(f,'sha256').hexdigest()
def validate_shot(s):
    if not isinstance(s,dict) or not re.fullmatch(r'[A-Za-z0-9_-]{1,100}',s.get('id','')):raise ValueError('Invalid shot ID')
    if not isinstance(s.get('name'),str) or not 1<=len(s['name'])<=180:raise ValueError('Invalid shot name')
    for k in ('p','pivot'):
        if len(s[k])!=3 or not all(isinstance(x,(float,int)) and math.isfinite(x) and abs(x)<1e4 for x in s[k]):raise ValueError('Invalid '+k)
    for k in ('hf','yaw','pitch','roll','sx','sy'):
        if not isinstance(s[k],(float,int)) or not math.isfinite(s[k]):raise ValueError('Invalid '+k)
    if not math.radians(4)<=s['hf']<=math.radians(175) or abs(s['pitch'])>=math.pi/2 or max(abs(s['sx']),abs(s['sy']))>.8:raise ValueError('Invalid camera optics')
    if any(type(s[k]) is not int or not 64<=s[k]<=8192 for k in ('w','h')) or s['curtain'] not in ('open','closed'):raise ValueError('Invalid camera size or curtain')
    thumb=s.get('thumbnail')
    if thumb and (not isinstance(thumb,str) or not re.fullmatch(r'data:image/jpeg;base64,[A-Za-z0-9+/=]+',thumb) or len(thumb)>500000):raise ValueError('Invalid thumbnail')
    if s.get('base') not in (None,'A_front','B_left','C_right','D_rear'):raise ValueError('Invalid base')
def dimensions(s,p,override=None):
    if p not in PRESETS:raise ValueError('Unsupported pipeline')
    q=p!='Blender draft'
    if override=='exact':
        w,h=s['w'],s['h']
    else:
        long=int(override or PRESETS[p])
        if long not in (512,1024,2048,4096):raise ValueError('Invalid output preset')
        g=math.gcd(s['w'],s['h']); a,b=s['w']//g,s['h']//g
        unit=16 if q else 1
        k=max(1,math.floor(long/(max(a,b)*unit)+.5))*unit
        w,h=a*k,b*k
    if min(w,h)<64 or max(w,h)>4096:raise ValueError('Exact ratio exceeds supported render bounds (64–4096 px)')
    if q and (w%16 or h%16):raise ValueError('Qwen requires dimensions divisible by 16. Choose a resolution preset or aligned shot size.')
    return [w,h]
def camera(s,w,h):
    y,p,r=s['yaw'],s['pitch'],s['roll']
    f=np.array([math.sin(y)*math.cos(p),math.cos(y)*math.cos(p),math.sin(p)])
    right=np.cross(f,[0,0,1]);right/=np.linalg.norm(right);up=np.cross(right,f)
    m=np.eye(4); m[:3,0]=right*math.cos(r)+up*math.sin(r);m[:3,1]=up*math.cos(r)-right*math.sin(r);m[:3,2]=-f;m[:3,3]=s['p']
    fx=w/(2*math.tan(s['hf']/2))
    return {'camera_to_world_blender':m.tolist(),'intrinsics_px':[[fx,0,(.5+s['sx'])*w],[0,fx,(.5-s['sy'])*h],[0,0,1]],'frame_px':[w,h],'horizontal_fov_deg':math.degrees(s['hf']),'vertical_fov_deg':math.degrees(2*math.atan(math.tan(s['hf']/2)*h/w))}
def default_prompt(s,project):
    if s.get('base'): return (project/'prompts'/('prompt_'+s['base']+'.txt')).read_text()
    p=(project/'prompts/prompt_B_left.txt').read_text()
    p=p.replace('It is drawn closed, leaving the passage into the bathtub alcove open. Entrance and dressing station are hidden. Oblique view; the central pier occludes part of the bath, and the arch is cropped by the left edge. The integrated head end is at the left of the image.',
      'The curtain is '+('drawn closed.' if s['curtain']=='closed' else 'drawn open and gathered at the track end.')+' Where visible, the entrance includes the wooden door and a low dressing bench with open cubbies, coat hooks and concealed shelf lighting; the separate walnut storage console has a dark countertop. Only depict these fixtures where indicated by the conditioning.')
    return p
def generate_passes(out):
    z=np.load(out/'z.npy'); ids=np.load(out/'id.npy'); n=np.load(out/'normal.npy')
    e=np.zeros(z.shape,bool)
    for a,b in ((np.s_[:-1,:],np.s_[1:,:]),(np.s_[:,:-1],np.s_[:,1:])):
        e[a]|=(ids[a]!=ids[b])|(abs(z[a]-z[b])/np.maximum(np.minimum(z[a],z[b]),1e-6)>.012)|(np.linalg.norm(n[a]-n[b],axis=2)>.23)
    Image.fromarray(np.repeat((e*255).astype(np.uint8)[...,None],3,axis=-1)).save(out/'geometry_edges.png')
    valid=np.isfinite(z)&(z>0)&(z<100)
    d=np.zeros_like(z); lo,hi=np.percentile(z[valid],[1,99]); d[valid]=np.clip((hi-z[valid])/max(hi-lo,1e-6),0,1)
    Image.fromarray((d*255).astype('uint8')).save(out/'depth.png')
    Image.fromarray((np.clip(n*.5+.5,0,1)*255).astype('uint8')).save(out/'normal.png')
    alb=np.clip(np.load(out/'albedo.npy'),0,1); alb=np.where(alb<=.0031308,12.92*alb,1.055*alb**(1/2.4)-.055)
    Image.fromarray((alb*255).astype('uint8')).save(out/'albedo.png')
    dump(out/'pass_metadata.json',{'edge_method':'V2.4 object ID, relative depth jump > .012, normal jump > .23','depth_preview':'near-white normalized linear camera Z, 1st–99th percentile; native z.npy is authoritative','near_m':float(lo),'far_m':float(hi)})
def render(spec,out,args):
    dump(out/'render_spec.json',spec)
    scene=Path(spec['scene_file']); script=ROOT/'render_job.py'
    ssh_args=getattr(args,'ssh_args',None)
    if ssh_args is None:
        ssh_args=(args.ssh_target,) if getattr(args,'ssh_target',None) else ()
    if ssh_args:
        # No persistent work required on pod. Remote stdout is tar only; logs go to stderr.
        with tarfile.open(out/'upload.tar','w') as t:
            for file,name in [(scene,'scene.blend'),(script,'render_job.py'),(out/'render_spec.json','job.json')]:t.add(file,arcname=name)
        command='set -eu; d=$(mktemp -d); trap \'rm -rf "$d"\' EXIT; cd "$d"; tar -xf -; mkdir out; '+shlex.quote(args.remote_blender)+' -b scene.blend --python-exit-code 1 --python render_job.py -- job.json out >&2; tar -C out -cf - .'
        with open(out/'upload.tar','rb') as inp,open(out/'download.tar','wb') as o,open(out/'blender.log','wb') as log:
            subprocess.run(['ssh','-o','BatchMode=yes','-o','ConnectTimeout=15',*ssh_args,command],stdin=inp,stdout=o,stderr=log,check=True,timeout=7200)
        with tarfile.open(out/'download.tar') as t:
            for member in t.getmembers():
                if member.isdir():continue
                name=member.name.removeprefix('./')
                if not member.isfile() or '/' in name or name.startswith('.'):raise ValueError('Unsafe remote artifact')
                atomic(out/name,t.extractfile(member).read())
        (out/'upload.tar').unlink();(out/'download.tar').unlink()
    else:
        with open(out/'blender.log','wb') as log:
            subprocess.run([args.blender,'-b',str(scene),'--python-exit-code','1','--python',str(script),'--',str(out/'render_spec.json'),str(out)],stdout=log,stderr=subprocess.STDOUT,check=True,timeout=7200)
    generate_passes(out)
    with Image.open(out/'rgb.png') as im:
        if list(im.size)!=spec['dimensions']:raise ValueError('Blender output dimensions mismatch')
class Comfy:
    def __init__(self,url,project):self.url=url.rstrip('/');self.project=Path(project)
    def request(self,path,body=None,headers=None,timeout=30):
        if isinstance(body,dict):body=json.dumps(body).encode();headers={'Content-Type':'application/json',**(headers or {})}
        try:
            with urlopen(Request(self.url+path,data=body,headers=headers or {}),timeout=timeout) as r:return r.read()
        except HTTPError as e:raise RuntimeError(f'ComfyUI HTTP {e.code}: '+e.read().decode(errors='replace')) from e
    def json(self,path,body=None,timeout=30):return json.loads(self.request(path,body,timeout=timeout))
    def upload(self,file):
        boundary=uuid.uuid4().hex; name=sha(file)+'.png'
        parts=[]
        for k,v in [('type','input'),('subfolder','frame_studio'),('overwrite','true')]:
            parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode())
        parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="image"; filename="{name}"\r\nContent-Type: image/png\r\n\r\n'.encode()+file.read_bytes()+b'\r\n')
        result=json.loads(self.request('/upload/image',b''.join(parts)+f'--{boundary}--\r\n'.encode(),{'Content-Type':'multipart/form-data; boundary='+boundary}))
        return '/'.join(x for x in [result.get('subfolder'),result['name']] if x)
    def submit(self,out,spec,remote):
        s=spec['shot']; w,h=spec['dimensions'];base=s.get('base') or 'B_left'; prefix='frame_studio/'+spec['id']
        api=json.loads((self.project/'workflows'/f'qwen21_spa_v24_{base}_api.json').read_text())
        ui=json.loads((self.project/'workflows'/f'qwen21_spa_v24_{base}.json').read_text())
        vals={24:{'prompt':spec['prompt'],'resolution':max(w,h)},26:{'noise_seed':spec['seed']},43:{'image':remote},71:{'width':w,'height':h},16:{'filename_prefix':prefix}}
        for i,kv in vals.items():api[str(i)]['inputs'].update(kv)
        # Legacy templates included the model category in ModelPatchLoader.name.
        # ComfyUI expects a filename relative to its models/model_patches root.
        patch_names={}
        for node_id,node in api.items():
            if node.get('class_type')=='ModelPatchLoader':
                name=node['inputs'].get('name')
                if isinstance(name,str):
                    normalized=name.replace('\\','/')
                    if normalized.startswith('model_patches/'):
                        name=normalized.removeprefix('model_patches/')
                        node['inputs']['name']=name
                    patch_names[str(node_id)]=name
        for node in ui['nodes']:
            i=node['id']; v=node.get('widgets_values')
            if i==24:v[0]=spec['prompt'];v[2]=max(w,h)
            elif i==26:v[0]=spec['seed']
            elif i==43:v[0]=remote
            elif i==71:v[0:2]=[w,h]
            elif i==16:v[0]=prefix
            elif str(i) in patch_names and isinstance(v,list) and v:v[0]=patch_names[str(i)]
        dump(out/'prompt_api.json',api);dump(out/'workflow.json',ui)
        # Save request before sending; unknown submission outcomes must not auto-retry.
        req={'prompt':api,'client_id':spec['id'],'extra_data':{'extra_pnginfo':{'workflow':ui}}}
        dump(out/'submission.json',req)
        res=self.json('/prompt',req);return res['prompt_id']
    def retrieve(self,pid,out,dims,update):
        misses=0
        while True:
            try:
                h=self.json('/history/'+pid)
                if pid in h:
                    entry=h[pid]
                    if entry.get('status',{}).get('status_str')=='error':raise RuntimeError('Comfy execution failed: '+str(entry['status'])[:3000])
                    images=[x for node in entry.get('outputs',{}).values() for x in node.get('images',[]) if x.get('type')=='output']
                    if not images:raise RuntimeError('Comfy history has no output image')
                    update('Downloading')
                    for i,x in enumerate(images):
                        b=self.request('/view?'+urlencode({k:x[k] for k in ('filename','subfolder','type')}),timeout=90)
                        with Image.open(io.BytesIO(b)) as im:
                            if im.format!='PNG' or list(im.size)!=dims:raise RuntimeError('Unexpected output format or size')
                            im.verify()
                        atomic(out/('qwen.png' if i==0 else f'qwen_{i+1}.png'),b)
                    dump(out/'comfy_history.json',entry);return
                q=self.json('/queue')
                found=any(len(row)>1 and row[1]==pid for group in ('queue_pending','queue_running') for row in q.get(group,[]))
                misses=0 if found else misses+1
                if misses>=4:raise RuntimeError('Prompt absent from connected pod queue and history; check original pod or explicitly retry.')
                update('Submitted')
            except (OSError,TimeoutError) as e:
                update('Waiting',str(e)[:250])
            time.sleep(3)
