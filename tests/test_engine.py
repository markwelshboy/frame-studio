import copy, io, json, math, tempfile, threading, unittest
from pathlib import Path
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
from types import SimpleNamespace
from PIL import Image
import engine as E
import app
from fixtures import create_project
def shot():
    return {'id':'B_left','name':'B','p':[1,2,3],'yaw':0,'pitch':0,'roll':0,
            'hf':math.pi/2,'w':512,'h':512,'sx':.1,'sy':-.05,'curtain':'closed',
            'pivot':[0,0,0],'base':'B_left'}
class FakeComfy(BaseHTTPRequestHandler):
    req=None
    def log_message(self,*_):pass
    def reply(self,x):
        if not isinstance(x,bytes): x=json.dumps(x).encode()
        self.send_response(200);self.end_headers();self.wfile.write(x)
    def do_POST(self):
        raw=self.rfile.read(int(self.headers['Content-Length']))
        if self.path=='/upload/image':
            assert b'name="subfolder"' in raw and b'frame_studio' in raw and b'PNG' in raw
            self.reply({'name':'test.png','subfolder':'frame_studio','type':'input'})
        elif self.path=='/prompt':
            type(self).req=json.loads(raw);self.reply({'prompt_id':'fake-id'})
        else:self.send_error(404)
    def do_GET(self):
        if self.path=='/history/fake-id':self.reply({'fake-id':{'outputs':{'16':{'images':[{'filename':'test.png','subfolder':'frame_studio','type':'output'}]}},'status':{'status_str':'success'}}})
        elif self.path.startswith('/view?'):
            out=io.BytesIO(); Image.new('RGB',(512,288)).save(out,format='PNG');self.reply(out.getvalue())
        elif self.path=='/system_stats':self.reply({'system':{},'devices':[]})
        else:self.send_error(404)
class Checks(unittest.TestCase):
    def test_camera(self):
        s=shot();E.validate_shot(s)
        v=E.camera(s,2048,2048)
        import numpy as np
        self.assertTrue(np.allclose(v['camera_to_world_blender'],[[1,0,0,1],[0,0,-1,2],[0,1,0,3],[0,0,0,1]],atol=1e-5))
        self.assertTrue(np.allclose(v['intrinsics_px'],[[1024,0,1228.8],[0,1024,1126.4],[0,0,1]],atol=.01))
        s.update(w=512,h=288)
        self.assertEqual(E.dimensions(s,'Qwen preview'),[512,288])
        s.update(w=400,h=500)
        w,h=E.dimensions(s,'Qwen preview');self.assertEqual(w*5,h*4);self.assertEqual(w%16+h%16,0)
        with self.assertRaises(ValueError):E.dimensions(s,'Qwen preview','exact')
    def test_state(self):
        with tempfile.TemporaryDirectory() as tmp:
            args=SimpleNamespace(data=Path(tmp),comfy_url='http://127.0.0.1:1')
            create_project(args.data/'project')
            st=app.Studio(args,start=False);s=shot();st.shots([s])
            job={'id':'job-test','shot':s,'preset':'Blender draft'}
            st.reconcile([job]);changed=copy.deepcopy(job);changed['shot']['p']=[0,0,0]
            st.reconcile([changed]);self.assertEqual(st.snapshot()['jobs'][0]['shot']['p'],s['p'])
            st.run();st.reconcile([]);self.assertEqual(st.snapshot()['jobs'][0]['status'],'Queued')
            st.update('job-test','Submitted',prompt_id='test')
            nxt=app.Studio(args,start=False);self.assertEqual(nxt.snapshot()['jobs'][0]['status'],'Queued')
    def test_render_resolution_and_production(self):
        with tempfile.TemporaryDirectory() as tmp:
            args=SimpleNamespace(data=Path(tmp),comfy_url='http://127.0.0.1:1')
            create_project(args.data/'project')
            st=app.Studio(args,start=False);s=shot();s.update(w=512,h=288)
            st.shots([s])
            job={'id':'job-review','shot':s,'preset':'Qwen preview','prompt':'Keep this prompt','seed':123}
            st.reconcile([job])
            self.assertEqual(st.snapshot()['jobs'][0]['dimensions'],[512,288])
            for size in ('1024','2048','4096'):
                job['output']=size
                st.reconcile([job])
                self.assertEqual(st.snapshot()['jobs'][0]['dimensions'],[int(size),int(size)*9//16])
            job['output']='exact';st.reconcile([job])
            st.update('job-review','Completed',prompt_id='old-comfy-id',artifacts=['qwen.png'],finished=123,archived=True)
            original=st.snapshot()['jobs'][0]
            st.action('job-review','production')
            review,prod=st.snapshot()['jobs']
            self.assertEqual(review,original)
            self.assertNotEqual(prod['id'],review['id'])
            self.assertEqual(prod['preset'],'Production plate')
            self.assertEqual(prod['dimensions'],[2048,1152])
            self.assertEqual(prod['status'],'Staged')
            for key in ('shot','prompt','seed','scene_sha256'):
                self.assertEqual(review[key],prod[key])
            for key in ('prompt_id','artifacts','finished','archived'):
                self.assertNotIn(key,prod)
            # Rendering a new resolution does not change the snapshotted scene.
            st.scene_hash='future-scene-hash'
            prod['output']='1024'
            st.reconcile([prod])
            self.assertEqual(st.snapshot()['jobs'][1]['dimensions'],[1024,576])
            self.assertEqual(st.snapshot()['jobs'][1]['scene_sha256'],original['scene_sha256'])
            st.run()
            self.assertEqual(st.snapshot()['jobs'][1]['status'],'Queued')
    def test_qwen_resolution_submission(self):
        from unittest.mock import patch
        with tempfile.TemporaryDirectory() as tmp:
            out=Path(tmp);c=E.Comfy('http://127.0.0.1:1',create_project(out/'project'))
            for w,h in ((512,512),(1024,1024),(2048,2048),(2048,1152),(1152,2048),(4096,2304)):
                with self.subTest(w=w,h=h):
                    spec={'shot':shot(),'dimensions':[w,h],'id':'job-test','prompt':'Test','seed':42}
                    with patch.object(c,'json',return_value={'prompt_id':'fake'}) as request:
                        c.submit(out,spec,'test.png')
                    req=request.call_args.args[1]
                    self.assertEqual(req['prompt']['71']['inputs']['width'],w)
                    self.assertEqual(req['prompt']['71']['inputs']['height'],h)
                    self.assertEqual(req['prompt']['24']['inputs']['resolution'],max(w,h))
                    ui={n['id']:n['widgets_values'] for n in req['extra_data']['extra_pnginfo']['workflow']['nodes']}
                    self.assertEqual(ui[71][:2],[w,h])
                    self.assertEqual(ui[24][2],max(w,h))
    def test_comfy(self):
        server=ThreadingHTTPServer(('127.0.0.1',0),FakeComfy);threading.Thread(target=server.serve_forever,daemon=True).start()
        try:
            with tempfile.TemporaryDirectory() as tmp:
                out=Path(tmp);c=E.Comfy('http://127.0.0.1:'+str(server.server_port),create_project(out/'project'));image=out/'geometry_edges.png';Image.new('RGB',(512,288)).save(image)
                s=shot();spec={'shot':s,'dimensions':[512,288],'id':'job-test','prompt':'Test editorial image','seed':42}
                path=c.upload(image);self.assertEqual(path,'frame_studio/test.png')
                pid=c.submit(out,spec,path);self.assertEqual(pid,'fake-id')
                req=FakeComfy.req;self.assertEqual(req['prompt']['71']['inputs']['width'],512);self.assertEqual(req['prompt']['71']['inputs']['height'],288)
                self.assertEqual(req['prompt']['24']['inputs']['resolution'],512);self.assertEqual(req['prompt']['21']['inputs']['denoise'],1)
                self.assertEqual(req['prompt']['68']['inputs']['strength'],1)
                self.assertIn('workflow',req['extra_data']['extra_pnginfo'])
                expected_patch='qwen_image_2.1_fun_controlnet_union_bf16.safetensors'
                self.assertEqual(req['prompt']['61']['inputs']['name'],expected_patch)
                ui=req['extra_data']['extra_pnginfo']['workflow']
                self.assertEqual(next(n for n in ui['nodes'] if n['id']==61)['widgets_values'][0],expected_patch)
                self.assertEqual(json.loads((out/'prompt_api.json').read_text())['61']['inputs']['name'],expected_patch)
                # Imported templates must not be changed on disk.
                self.assertEqual(json.loads((c.project/'workflows/qwen21_spa_v24_B_left_api.json').read_text())['61']['inputs']['name'],'model_patches/'+expected_patch)
                c.retrieve(pid,out,[512,288],lambda *a:None);self.assertTrue((out/'qwen.png').exists())
        finally:server.shutdown();server.server_close()
    def test_model_patch_paths(self):
        from unittest.mock import patch
        with tempfile.TemporaryDirectory() as tmp:
            out=Path(tmp)
            c=E.Comfy('http://127.0.0.1:1',create_project(out/'project'))
            template=c.project/'workflows/qwen21_spa_v24_B_left_api.json'
            spec={'shot':shot(),'dimensions':[512,512],'id':'job-test','prompt':'Test','seed':42}
            for source,expected in [('patch.safetensors','patch.safetensors'),
                ('subfolder/patch.safetensors','subfolder/patch.safetensors'),
                ('model_patches/subfolder/patch.safetensors','subfolder/patch.safetensors'),
                (r'model_patches\subfolder\patch.safetensors','subfolder/patch.safetensors')]:
                with self.subTest(source=source):
                    api=json.loads(template.read_text())
                    api['61']['inputs']['name']=source
                    api['90']={'class_type':'OtherLoader','inputs':{'name':'model_patches/other.safetensors'}}
                    template.write_text(json.dumps(api))
                    with patch.object(c,'json',return_value={'prompt_id':'fake'}) as request:
                        c.submit(out,spec,'test.png')
                    req=request.call_args.args[1]
                    self.assertEqual(req['prompt']['61']['inputs']['name'],expected)
                    self.assertEqual(req['prompt']['90']['inputs']['name'],'model_patches/other.safetensors')
                    ui=req['extra_data']['extra_pnginfo']['workflow']
                    self.assertEqual(next(n for n in ui['nodes'] if n['id']==61)['widgets_values'][0],expected)
if __name__=='__main__':unittest.main()
