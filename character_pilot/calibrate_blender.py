"""Run inside Blender: --background --python calibrate_blender.py -- RUN_DIRECTORY"""
import argparse
import json
import math
from pathlib import Path
import sys
import bpy


def load(path):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=str(path))
    objects = list(bpy.context.scene.objects)
    rigs = [o for o in objects if o.type == 'ARMATURE']
    if len(rigs) != 1:
        raise ValueError(f"{path}: expected one armature, found {len(rigs)}")
    rig = rigs[0]
    # Blender's glTF importer can create hidden mesh objects for bone display.
    # They are NOT part of the body and must not affect its metric bounds.
    meshes = [o for o in objects if o.type == 'MESH' and
              any(m.type == 'ARMATURE' and m.object == rig
                  for m in o.modifiers)]
    if not meshes:
        raise ValueError(f"{path}: no skinned body mesh bound to {rig.name!r}")
    excluded = [o.name for o in objects if o.type == 'MESH' and o not in meshes]
    print(f"{path.name}: measuring skinned meshes {[o.name for o in meshes]}; "
          f"excluding other meshes {excluded}", flush=True)
    # Scale only the imported character hierarchy, not auxiliary bone shapes.
    character_objects = set([rig, *meshes])
    for obj in list(character_objects):
        parent = obj.parent
        while parent is not None:
            character_objects.add(parent)
            parent = parent.parent
    frames = [a.frame_range[0] for a in bpy.data.actions]
    frame = min(frames) if frames else 1
    bpy.context.scene.frame_set(math.floor(frame), subframe=frame % 1)
    bpy.context.view_layer.update()
    return [o for o in objects if o in character_objects], meshes


def bounds(meshes):
    deps = bpy.context.evaluated_depsgraph_get()
    lo, hi = [float('inf')]*3, [-float('inf')]*3
    for obj in meshes:
        evaluated = obj.evaluated_get(deps)
        mesh = evaluated.to_mesh()
        try:
            for v in mesh.vertices:
                p = evaluated.matrix_world @ v.co
                for i in range(3):
                    lo[i] = min(lo[i], p[i])
                    hi[i] = max(hi[i], p[i])
        finally:
            evaluated.to_mesh_clear()
    if not all(math.isfinite(x) for x in lo+hi):
        raise ValueError("Geometry has no finite bounds")
    return lo, hi


def extents(meshes):
    lo, hi = bounds(meshes)
    return [b-a for a,b in zip(lo,hi)]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('run', type=Path)
    parser.add_argument('--confirm-standing', action='store_true',
                        help='Confirm that the standing driver is upright, head-to-heel, not tilted or cropped')
    args = parser.parse_args(sys.argv[sys.argv.index('--')+1:])
    directory = args.run.resolve()
    manifest = json.loads((directory/'manifest.json').read_text())
    files = [directory/(name+'.glb') for name in manifest['drivers']]
    if not all(p.is_file() for p in files):
        raise FileNotFoundError('Retrieve all GLBs first')
    _, meshes = load(directory/'standing.glb')
    size = extents(meshes)
    target = float(manifest['height_m'])
    if size[2] <= max(size[:2]) or size[2] <= 0 or not 0.8 <= target <= 2.5:
        raise ValueError(f"Standing pose not plausibly upright: XYZ extents {size}")
    factor = target / size[2]
    print(f"Standing XYZ extents: {size}; uniform scale: {factor:.6f}", flush=True)
    if not args.confirm_standing:
        print("Inspect standing.glb for pose and orientation; rerun with --confirm-standing to save.")
        return
    output = directory/'blender'
    output.mkdir(exist_ok=False)
    report = {}
    for path in files:
        objects, meshes = load(path)
        root = bpy.data.objects.new('Character_Metric_Root', None)
        bpy.context.scene.collection.objects.link(root)
        for obj in objects:
            if obj.parent is None:
                world = obj.matrix_world.copy()
                obj.parent = root
                obj.matrix_world = world
        root.scale = (factor,)*3
        scene = bpy.context.scene
        scene.unit_settings.system = 'METRIC'
        scene.unit_settings.scale_length = 1
        bpy.context.view_layer.update()
        scaled = extents(meshes)
        if path.stem == 'standing' and not math.isclose(scaled[2],target,rel_tol=0.001):
            raise ValueError(f"Metric calibration failed: {scaled[2]}")
        bpy.ops.wm.save_as_mainfile(filepath=str(output/(path.stem+'.blend')))
        report[path.stem] = {'scaled_extents_m':scaled}
    (output/'calibration.json').write_text(json.dumps({
        'standing_height_m':target, 'scale_factor':factor, 'standing_original_extents':size,
        'poses':report, 'orientation':'source pose; manual room alignment still required'
    },indent=2)+'\n')


if __name__ == '__main__':
    main()
