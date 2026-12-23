import json
import struct
import unittest
from unittest.mock import patch
import pilot


class PilotTests(unittest.TestCase):
    def test_shared_shape(self):
        graph, outputs = pilot.make_graph(pilot.MODEL, ['a','b','c'],
                    {'standing':'a','prone':'d','poseography':'e'}, 'test')
        self.assertEqual(len(outputs),3)
        profiles = [k for k,n in graph.items() if n['class_type']=='SAM3DBodyMod_DetectShape']
        self.assertEqual(len(profiles),1)
        for n in graph.values():
            if n['class_type']=='SAM3DBodyMod_ApplyShape':
                self.assertEqual(n['inputs']['shape_profile'],[profiles[0],0])
            for val in n['inputs'].values():
                if isinstance(val,list):
                    self.assertIn(val[0],graph)
        self.assertEqual(len([n for n in graph.values() if n['class_type']=='SaveGLB']),3)

    def test_preflight(self):
        info = {n:{} for n in pilot.NODES}
        info['SAM3DBody_Loader']={'input':{'required':{'model_file':[[pilot.MODEL]]}}}
        with patch.object(pilot,'request',return_value=info):
            pilot.preflight('http://localhost',pilot.MODEL)
            with self.assertRaises(RuntimeError):
                pilot.preflight('http://localhost','wrong')
        with patch.object(pilot,'request',return_value={}):
            with self.assertRaises(RuntimeError):
                pilot.preflight('http://localhost',pilot.MODEL)

    def test_native_combo_preflight(self):
        info = {n:{} for n in pilot.NODES}
        required = {'model_file': ['COMBO', {'options': [pilot.MODEL]}]}
        info['SAM3DBody_Loader'] = {'input': {'required': required}}
        with patch.object(pilot, 'request', return_value=info):
            self.assertIs(pilot.preflight('http://localhost', pilot.MODEL), info)
            with self.assertRaisesRegex(RuntimeError, 'not listed'):
                pilot.preflight('http://localhost', 'missing.safetensors')
            required['model_file'][1]['options'] = []
            with self.assertRaisesRegex(RuntimeError, r'Available: \[\]'):
                pilot.preflight('http://localhost', pilot.MODEL)
            required['model_file'] = ['COMBO', {}]
            with self.assertRaisesRegex(RuntimeError, 'Unrecognized'):
                pilot.preflight('http://localhost', pilot.MODEL)

    def test_glb_header(self):
        doc={'skins':[{'joints':list(range(127))}],
             'nodes':[{'mesh':0,'skin':0}],'animations':[{}]}
        content=json.dumps(doc).encode()
        content+=b' '*((-len(content))%4)
        data=struct.pack('<4s4I',b'glTF',2,len(content)+20,len(content),0x4E4F534A)+content
        self.assertEqual(pilot.glb_info(data)['joint_count'],127)
        with self.assertRaises(ValueError):
            pilot.glb_info(data[:-1])

    def test_history(self):
        f={'filename':'body.glb','type':'output','subfolder':'test'}
        self.assertEqual(pilot.find_glb({'3d':[f]}),f)
        with self.assertRaises(RuntimeError):
            pilot.find_glb({'3d':[]})


if __name__=='__main__':
    unittest.main()
