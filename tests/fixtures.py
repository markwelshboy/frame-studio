"""Synthetic assets for coordinator tests (no private scene data)."""
import json
from pathlib import Path
import project_data as P

def create_project(root):
    root=Path(root)
    meta={'cameras':[]}
    for n in P.REQUIRED:
        path=root/n
        path.parent.mkdir(parents=True,exist_ok=True)
        if n.endswith('.blend'):
            path.write_bytes(b'Synthetic scene fixture, not a Blender file.')
        elif n.endswith('camera_metadata.json'):
            path.write_text(json.dumps(meta))
        elif n.endswith('_api.json'):
            nodes={str(i):{'inputs':{}} for i in (24,26,43,71,16,21,68)}
            nodes['21']['inputs']['denoise']=1
            nodes['68']['inputs']['strength']=1
            nodes['61']={'class_type':'ModelPatchLoader','inputs':{'name':'model_patches/qwen_image_2.1_fun_controlnet_union_bf16.safetensors'}}
            path.write_text(json.dumps(nodes))
        elif 'workflows/' in n:
            path.write_text(json.dumps({'nodes':[{'id':i,'widgets_values':[None]*3} for i in (24,26,43,71,16)]+[{'id':61,'type':'ModelPatchLoader','widgets_values':['model_patches/qwen_image_2.1_fun_controlnet_union_bf16.safetensors']}]}))
        elif n.endswith('.json'):
            path.write_text('{}')
        else:
            path.write_text('Synthetic test prompt.')
    (root/P.BROWSER).write_text(json.dumps({'assets':{b:{} for b in P.BASES},
                                          'mesh':{k:{} for k in ('room','open','closed')},
                                          'metadata':meta},separators=(',',':')))
    return root
