import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from extraction_debug import candidates, make_graph, Debug, VIEWS

class ExtractionDebugTests(unittest.TestCase):
    def graph(self,batch,**kwargs):
        return make_graph(candidates(batch,**kwargs),{v:v+'.png' for v in VIEWS},'test')
    def nodes(self,g,kind):
        return [n['inputs'] for n in g.values() if n['class_type']==kind]
    def test_raw_sweeps(self):
        g,outputs=self.graph('views')
        self.assertEqual(len(outputs),4)
        self.assertEqual(len(self.nodes(g,'SAM3DBody_Predict')),4)
        self.assertFalse(self.nodes(g,'SAM3DBodyMod_ApplyShape'))
        g,outputs=self.graph('fov')
        self.assertEqual(len(outputs),12)
        self.assertEqual(sorted(n['fov'] for n in self.nodes(g,'SAM3DBody_Predict')),[0,0,15,15,20,20,25,25,30,30,40,40])
    def test_shape_controls(self):
        g,outputs=self.graph('shape',driver='left',fov=25)
        self.assertEqual(len(outputs),4)
        self.assertEqual([n['fov'] for n in self.nodes(g,'SAM3DBody_Predict')],[25])
        self.assertEqual([n['fit_iterations'] for n in self.nodes(g,'SAM3DBodyMod_DetectShape')],[0,24])
        self.assertEqual([n['fov'] for n in self.nodes(g,'SAM3DBodyMod_DetectShape')],[0,0])
        self.assertEqual([n['proportion_strength'] for n in self.nodes(g,'SAM3DBodyMod_ApplyShape')],[0,1,1])
        self.assertEqual(len(set(outputs.values())),4)
    def test_invalid(self):
        with self.assertRaises(ValueError):candidates('shape',fov=999)
        with self.assertRaises(ValueError):candidates('other')
    def test_restart_and_resume_guard(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d);target={'pod_id':'one'};debug=Debug(root,'http://localhost:47960',target)
            id='a'*32;debug.path(id).mkdir()
            run={'id':id,'status':'submitted','created':1,'url':debug.url,'target':target,'prompt_id':'abc','candidates':[],'inputs':{}}
            debug.save(run)
            other=Debug(root,debug.url,{'pod_id':'two'})
            self.assertEqual(other.read(id)['status'],'interrupted')
            with self.assertRaises(ValueError):other.action({'action':'resume','id':id})
            self.assertIsNone(other.asset(id,'../other.glb'))
            self.assertIsNone(other.asset('../x','abc.glb'))
    def test_local_asset_and_partial_retrieval(self):
        with tempfile.TemporaryDirectory() as d:
            debug=Debug(Path(d),'http://localhost:47960',{'pod_id':'one'})
            id='b'*32;out=debug.path(id);out.mkdir()
            run={'id':id,'created':1,'status':'submitted','prompt_id':'pid',
                 'inputs':{},'candidates':[{'id':'one','status':'pending'},{'id':'two','status':'pending'}],
                 'outputs':{'one':'10','two':'20'}}
            f={'filename':'one.glb','subfolder':'test','type':'output'}
            history={'pid':{'outputs':{'10':{'3d':[f]}},'status':{'status_str':'error','completed':False}}}
            with patch('extraction_debug.pilot.request',side_effect=[history,b'glb']),patch('extraction_debug.pilot.glb_info',return_value={'joint_count':127}):
                debug.work(run,True)
            saved=debug.read(id)
            self.assertEqual(saved['status'],'partial')
            self.assertEqual(saved['candidates'][0]['status'],'completed')
            self.assertEqual(debug.asset(id,'one.glb'),out/'one.glb')
            self.assertIsNone(debug.asset(id,'two.glb'))

    def test_neutral_pair_requires_matching_sources(self):
        def source(id,view,hashes):
            return dict(id=id,trial='trial-01',batch='shape',model='MHR',created=1,
                        inputs={v:dict(sha256=h) for v,h in zip(VIEWS,hashes)},
                        candidates=[dict(id=view+'-0-shape-proportions',view=view,fov=0,
                            mode='shape-proportions',status='completed',artifact={'sha256':'a'*64})])
        with tempfile.TemporaryDirectory() as d:
            debug=Debug(Path(d),'http://localhost:47960')
            f=source('a'*32,'front',['1'*64]*4)
            s=source('b'*32,'left',['1'*64]*4)
            self.assertEqual(debug.neutral_pairs([f,s])[0]['left'],s['id'])
            s['inputs']['rear']['sha256']='2'*64
            self.assertEqual(debug.neutral_pairs([f,s]),[])
            with self.assertRaises(ValueError):make_graph(candidates('neutral'),{},'test')

    def test_adopt_unscaled_canonical_preserves_legacy(self):
        import hashlib
        import character_viewer as C
        import character_lab as L
        from test_neutral_reconstruction import synthetic
        from character_pilot.neutral_reconstruction import reconstruct
        original = synthetic(.28,.02)
        corrected, calibrated, diagnostics = reconstruct(original,synthetic(.06,.18),1.75)
        with tempfile.TemporaryDirectory() as d:
            root=Path(d);trial=root/'trial-01';trial.mkdir()
            (trial/'manifest.json').write_text(json.dumps({'height_m':1.75}))
            (trial/'standing.glb').write_bytes(original)
            (trial/'prone.glb').write_bytes(original)
            debug=Debug(root,'http://localhost:47960')
            id='d'*32;out=debug.path(id);out.mkdir()
            rows=candidates('neutral')
            for row,content in zip(rows[2:],(corrected,calibrated)):
                (out/(row['id']+'.glb')).write_bytes(content)
                row.update(status='completed',artifact={'sha256':hashlib.sha256(content).hexdigest()})
            debug.save(dict(id=id,trial='trial-01',height_m=1.75,created=2,batch='neutral',
                            model='MHR',status='completed',inputs={},candidates=rows,diagnostics=diagnostics))
            state={'pose_base':'source','rotation_deg':[0,0,0],'translation_m':[0,0,0],
                   'metric':True,'joints':{},'support':{'mode':'none','height_m':.78,'xray':False}}
            # use known-valid support mode
            state['support']['mode']='table'
            sha=L.checksum(trial/'standing.glb')
            request=dict(trial='trial-01',pose='standing',source_sha256=sha,state=state)
            legacy=L.save(root,{**request,'action':'calibration','confirmed':True,'raw_extents_m':[.45,1.67,.44]})['calibration']
            payload=dict(action='adopt',id=id,trial='trial-01',confirmed=True)
            with self.assertRaises(ValueError):debug.action({**payload,'confirmed':False})
            record=debug.action(payload)['canonical']
            self.assertEqual(record,debug.action(payload)['canonical'])
            entry,assets=C.trial_catalog(root,'trial-01')
            self.assertEqual(entry['preferred_pose'],'canonical')
            self.assertEqual(assets['mesh-canonical'].read_bytes(),corrected)
            self.assertEqual((trial/'standing.glb').read_bytes(),original)
            self.assertEqual(L.get(root,'trial-01','prone')['calibration'],legacy)
            self.assertIsNone(L.get(root,'trial-01','canonical')['calibration'])
            self.assertEqual(L.get(root,'trial-01','canonical')['standing_sha256'],record['sha256'])
            L.save(root,{**request,'pose':'canonical','source_sha256':record['sha256'],
                         'action':'calibration','confirmed':True,'raw_extents_m':[.45,1.71,.3]})
            self.assertEqual(L.get(root,'trial-01','prone')['calibration'],legacy)
            self.assertEqual(L.get(root,'trial-01','canonical')['calibration']['raw_height_m'],1.71)
            (out/'neutral-corrected.glb').write_bytes(calibrated)
            with self.assertRaises(ValueError):debug.action(payload)
