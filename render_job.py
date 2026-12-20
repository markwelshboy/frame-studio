"""Runs inside Blender; no external Python packages needed except bundled numpy."""
import bpy, numpy as np, sys, json, math
from pathlib import Path
from mathutils import Matrix
from bpy_extras.object_utils import world_to_camera_view
from mathutils import Vector

spec_path, out_path = sys.argv[sys.argv.index('--')+1:]
spec=json.loads(Path(spec_path).read_text())
out=Path(out_path).resolve(); out.mkdir(parents=True,exist_ok=True)
scene=bpy.context.scene
s=spec['shot']; w,h=spec['dimensions']; m=spec['camera']['camera_to_world_blender']
cam_data=bpy.data.cameras.new('Frame Studio Camera')
cam=bpy.data.objects.new('Frame Studio Camera',cam_data); scene.collection.objects.link(cam)
cam.matrix_world=Matrix(m); scene.camera=cam
cam_data.type='PERSP'; cam_data.sensor_fit='HORIZONTAL'; cam_data.sensor_width=36
cam_data.lens=18/math.tan(s['hf']/2)
cam_data.shift_x=-s['sx']; cam_data.shift_y=-s['sy']*h/w
cam_data.clip_start=.02; cam_data.clip_end=100
scene.render.resolution_x=w; scene.render.resolution_y=h; scene.render.resolution_percentage=100
scene.render.pixel_aspect_x=scene.render.pixel_aspect_y=1
for st in ('open','closed'):
    obj=bpy.data.objects['Privacy curtain '+st]
    obj.hide_render=st!=s['curtain']; obj.hide_set(st!=s['curtain'])
scene['curtain_state']=s['curtain']
scene.render.engine='CYCLES'
device=spec.get('device','CPU')
if device!='CPU':
    prefs=bpy.context.preferences.addons['cycles'].preferences
    prefs.compute_device_type=device; prefs.get_devices()
    enabled=[d for d in prefs.devices if d.type==device]
    if not enabled: raise RuntimeError('No Cycles '+device+' device found')
    for d in prefs.devices: d.use=d.type==device
    scene.cycles.device='GPU'
else:
    scene.cycles.device='CPU'; scene.render.threads_mode='FIXED'; scene.render.threads=spec.get('threads',8)
scene.cycles.samples=spec['samples']; scene.cycles.use_denoising=(device=='OPTIX')
if device=='OPTIX': scene.cycles.denoiser='OPTIX'
scene.cycles.use_adaptive_sampling=True; scene.cycles.adaptive_threshold=.10
scene.cycles.adaptive_min_samples=min(8,spec['samples'])
mapping={n.file_slots[0].path.split('_')[-2]:n for n in scene.node_tree.nodes if n.bl_idname=='CompositorNodeOutputFile'}
assert set(mapping)=={'z','id','normal','albedo'},mapping
for kind,node in mapping.items():
    node.mute=False; node.base_path=str(out); node.file_slots[0].path=kind+'_'
scene.frame_set(1); bpy.context.view_layer.update()
# Independently check actual projection (optical axis and a one-unit x offset).
p=cam.matrix_world.translation; r=cam.matrix_world.to_3x3()@Vector((1,0,0)); f=cam.matrix_world.to_3x3()@Vector((0,0,-1))
a=world_to_camera_view(scene,cam,p+f*2); b=world_to_camera_view(scene,cam,p+f*2+r)
expected=(.5+s['sx'],.5+s['sy'])
if max(abs(a.x-expected[0]),abs(a.y-expected[1]),abs((b.x-a.x)-1/(4*math.tan(s['hf']/2))))>1e-5:
    raise RuntimeError('Camera projection mismatch '+str((a.x,a.y,expected,b.x-a.x)))
(out/'projection.json').write_text(json.dumps({'principal_point_px':[a.x*w,(1-a.y)*h],'fx':(b.x-a.x)*w*2,'matrix':[list(row) for row in cam.matrix_world]},indent=2))
scene.render.image_settings.file_format='PNG'; scene.render.image_settings.color_mode='RGB'; scene.render.image_settings.color_depth='8'
scene.render.filepath=str(out/'rgb.png')
bpy.ops.render.render(write_still=True)
for kind in mapping:
    file=out/(kind+'_0001.exr')
    im=bpy.data.images.load(str(file),check_existing=False)
    a=np.empty(len(im.pixels),dtype=np.float32); im.pixels.foreach_get(a)
    a=a.reshape(im.size[1],im.size[0],-1)[::-1].copy()
    np.save(out/(kind+'.npy'),a[:,:,:3] if kind in ('normal','albedo') else a[:,:,0])
    bpy.data.images.remove(im); file.unlink()
print('FRAME STUDIO RENDER COMPLETE',flush=True)
