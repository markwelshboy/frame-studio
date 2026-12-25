"""Isolated, headless Better Ragdoll benchmark; run with Blender, not Python."""
import argparse
import importlib
import json
import math
import sys
from pathlib import Path

import bpy
from mathutils import Quaternion, Vector

CASES = ("prone", "wall", "squat", "seated")
MODES = {"passive": 0.0, "gentle": 10.0, "engaged": 300.0}
AXIS_X = Vector((1, 0, 0))


def arguments():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--addon-root", type=Path, required=True,
                   help="Checkout containing better_ragdoll/ (external dependency)")
    p.add_argument("--out", type=Path, required=True)
    p.add_argument("--case", choices=(*CASES, "all"), default="all")
    p.add_argument("--seconds", type=float, default=3)
    p.add_argument("--hz", type=int, default=120)
    p.add_argument("--engaged", type=float, default=300)
    p.add_argument("--damping", type=float, default=0.85)
    p.add_argument("--no-glb", action="store_true")
    a = p.parse_args(sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else [])
    if a.seconds < 0.5 or a.hz < 30 or a.engaged < 0 or a.damping < 0:
        p.error("Require seconds >= .5, hz >= 30, and nonnegative tension/damping")
    return a


def synthetic_rig():
    """Metric 1.75 m rest skeleton, no character data or skin."""
    arm = bpy.data.armatures.new("Metric test skeleton")
    obj = bpy.data.objects.new("Metric test skeleton", arm)
    bpy.context.collection.objects.link(obj)
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    bpy.ops.object.mode_set(mode="EDIT")
    roles = {}

    def bone(name, role, head, tail, parent=None):
        b = arm.edit_bones.new(name)
        b.head, b.tail = head, tail
        if parent:
            b.parent = arm.edit_bones[parent]
        roles[name] = role

    bone("pelvis", "PELVIS", (0, 0, .94), (0, 0, 1.08))
    bone("lumbar", "SPINE", (0, 0, 1.08), (0, 0, 1.27), "pelvis")
    bone("chest", "SPINE", (0, 0, 1.27), (0, 0, 1.46), "lumbar")
    bone("neck", "NECK", (0, 0, 1.46), (0, 0, 1.55), "chest")
    bone("head", "HEAD", (0, 0, 1.55), (0, 0, 1.75), "neck")
    for sign, side in ((1, "L"), (-1, "R")):
        n = lambda name: name + "." + side
        shoulder = (sign*.19, 0, 1.43)
        elbow = (sign*.19, 0, 1.13)
        wrist = (sign*.19, 0, .88)
        bone(n("collar"), "CLAVICLE", (0, 0, 1.46), shoulder, "chest")
        bone(n("upper_arm"), "UPPER_ARM", shoulder, elbow, n("collar"))
        bone(n("forearm"), "FOREARM", elbow, wrist, n("upper_arm"))
        bone(n("hand"), "HAND", wrist, (sign*.19, 0, .71), n("forearm"))
        hip = (sign*.10, 0, .94)
        knee = (sign*.10, 0, .52)
        ankle = (sign*.10, 0, .09)
        bone(n("thigh"), "THIGH", hip, knee, "pelvis")
        bone(n("shin"), "SHIN", knee, ankle, n("thigh"))
        bone(n("foot"), "FOOT", ankle, (sign*.10, -.16, .045), n("shin"))
    bpy.ops.object.mode_set(mode="OBJECT")
    for name, role in roles.items():
        p = obj.pose.bones[name].better_ragdoll
        p.role = role
        p.load_preset()
    obj.better_ragdoll.forward_axis = "NEG_Y"
    return obj


def seed_pose(model, case, neutral_pose):
    # Explicit joint angles; no camera-space estimate or world-space drives.
    # Flexion values are in the upstream add-on's anatomical convention.
    values = {
        "prone": {"UPPER_ARM": (0, 9, 0), "FOREARM": (5, 0, 0),
                  "SHIN": (4, 0, 0), "FOOT": (-35, 0, 0)},
        "wall": {"UPPER_ARM": (70, 12, 0), "FOREARM": (18, 0, 0),
                 "HAND": (-35, 0, 0), "THIGH": (0, 4, 0), "SHIN": (4, 0, 0),
                 "FOOT": (15, 0, 0)},
        "squat": {"UPPER_ARM": (75, 7, 0), "FOREARM": (18, 0, 0),
                  "THIGH": (105, 9, 0), "SHIN": (125, 0, 0), "FOOT": (15, 0, 0)},
        "seated": {"UPPER_ARM": (15, 7, 0), "FOREARM": (85, 0, 0),
                   "THIGH": (90, 7, 0), "SHIN": (90, 0, 0)},
    }[case]
    for j in model.joints:
        b = model.bodies[j.child]
        v = values.get(b.role, (0, 0, 0))
        for k, name in enumerate(("flex", "abd", "twist")):
            lo, hi, _ = getattr(j, name)
            x = math.radians(v[k] * (-1 if k and b.side == "RIGHT" else 1))
            setattr(j, name, (lo, hi, min(hi, max(lo, x))))
    tilt = {"prone": 90, "wall": 20, "squat": 24, "seated": 0}[case]
    poses = neutral_pose(model, lambda b: (b.com.copy(),
                        Quaternion(AXIS_X, math.radians(tilt)) @ b.rest_rot))
    return poses


def endpoints(b, pose):
    x, q = pose
    return x + q @ b.seg_a, x + q @ b.seg_b


def lower(b, pose):
    return min(p.z for p in endpoints(b, pose)) - b.radius


def front(b, pose):
    return min(p.y for p in endpoints(b, pose)) - b.radius


def shifted(poses, v):
    return [(x + v, q.copy()) for x, q in poses]


def box(name, center, size):
    bpy.ops.mesh.primitive_cube_add(size=1, location=center)
    o = bpy.context.object
    o.name = name
    o.dimensions = size
    return o


def setup(model, case, poses):
    # Analytic surfaces match the corresponding closed box colliders.
    surfaces = []
    if case == "prone":
        z = .78
        poses = shifted(poses, Vector((0, 0, z + .012 - min(
            lower(b, poses[b.index]) for b in model.bodies))))
        # Fit table to the initial longitudinal envelope, not a camera crop.
        low = min(front(b, poses[b.index]) for b in model.bodies)
        high = max(max(p.y for p in endpoints(b, poses[b.index]))+b.radius for b in model.bodies)
        mid_y = (low+high)/2
        surfaces.append(dict(name="table", center=[0, mid_y, z-.06], size=[.85, 2.1, .12]))
    elif case == "seated":
        pelvis = model.bodies[0]
        dz = .45 + .008 - lower(pelvis, poses[0])
        poses = shifted(poses, Vector((0, 0, dz)))
        x, q = poses[0]
        surfaces.append(dict(name="seat", center=[x.x, x.y+.075, .40], size=[.55, .55, .10]))
    else:
        feet = [b for b in model.bodies if b.role == "FOOT"]
        poses = shifted(poses, Vector((0, 0, .006-min(lower(b, poses[b.index]) for b in feet))))
        if case == "wall":
            hands = [b for b in model.bodies if b.role == "HAND"]
            plane = min(front(b, poses[b.index]) for b in hands)-.006
            surfaces.append(dict(name="wall", center=[0, plane-.05, 1.15], size=[1.5, .1, 2.3]))
    return poses, surfaces


def snapshot(model, poses, surfaces):
    mass = sum(b.mass for b in model.bodies)
    com = sum((poses[b.index][0]*b.mass for b in model.bodies), Vector())/mass
    bodies = {}
    for b in model.bodies:
        a, c = endpoints(b, poses[b.index])
        gaps = {"floor": round(min(a.z,c.z)-b.radius, 5)}
        for s in surfaces:
            x,y,z = s["center"]; w,d,h = s["size"]
            if s["name"] == "wall":
                gaps["wall"] = round(min(a.y,c.y)-b.radius-(y+d/2),5)
            else:
                # Signed gap only for capsules whose endpoints project over surface.
                relevant = [p for p in (a,c) if abs(p.x-x)<=w/2+b.radius and abs(p.y-y)<=d/2+b.radius]
                if relevant:
                    gaps[s["name"]] = round(min(p.z for p in relevant)-b.radius-(z+h/2),5)
        bodies[b.primary] = dict(role=b.role, side=b.side,
            center=list(poses[b.index][0]), quaternion_wxyz=list(poses[b.index][1]),
            radius=b.radius, endpoints=[list(a),list(c)], plane_gaps_m=gaps)
    errors = [(poses[j.parent][0]+poses[j.parent][1]@j.anchor_p-
               poses[j.child][0]-poses[j.child][1]@j.anchor_c).length for j in model.joints]
    return dict(com_m=list(com), pelvis_m=list(poses[0][0]),
                max_joint_anchor_error_m=max(errors, default=0), bodies=bodies)


def case_has_wall(surfaces):
    return any(s["name"] == "wall" for s in surfaces)


def run(model, initial, surfaces, bvh, Solver, Params, tension, args):
    p = Params()
    p.tension = tension
    p.tension_damping = args.damping
    solver = Solver(model,p)
    solver.bvh = bvh
    for i,(x,q) in enumerate(initial):
        solver.set_body(i,x,q)
    n = len(initial)
    speed = []
    steps = round(args.seconds*args.hz)
    last = max(1, round(.3*args.hz))
    contacts = set()
    upward_contacts = set()
    wall_contacts = set()
    has_wall = case_has_wall(surfaces)
    for i in range(steps):
        solver.substep(1/args.hz, [0.0]*n, [None]*n)
        if i >= steps-last:
            speed.append(max(v.length for v in solver.v))
            for c in solver.contacts:
                if c.lam <= 0:
                    continue
                name = model.bodies[c.body].primary
                contacts.add(name)
                if c.normal.z > .7:
                    upward_contacts.add(name)
                if has_wall and c.normal.y > .7:
                    wall_contacts.add(name)
    poses = solver.poses()
    result = snapshot(model,poses,surfaces)
    result.update(tension=tension, peak_body_speed_last_0p3s_m_s=max(speed),
                  contacting_bodies_last_0p3s=sorted(contacts),
                  upward_normal_contacts_last_0p3s=sorted(upward_contacts),
                  wall_normal_contacts_last_0p3s=sorted(wall_contacts),
                  pelvis_displacement_m=(poses[0][0]-initial[0][0]).length,
                  body_center_displacement_m={
                      b.primary:(poses[b.index][0]-initial[b.index][0]).length
                      for b in model.bodies})
    return poses,result


def capsule_mesh(name, a, b, r, mat, offset):
    # Display collision volumes only, not a reconstructed or photorealistic person.
    axis = b-a
    length = axis.length
    q = Vector((0,0,1)).rotation_difference(axis.normalized()) if length>1e-7 else Quaternion()
    verts=[]; faces=[]; n=12
    for center, start, stop in ((a,-math.pi/2,0),(b,0,math.pi/2)):
        for k in range(5):
            t=start+(stop-start)*k/4
            for j in range(n):
                phi=2*math.pi*j/n
                local=Vector((r*math.cos(t)*math.cos(phi),r*math.cos(t)*math.sin(phi),r*math.sin(t)))
                verts.append(tuple(center+q@local+offset))
    for k in range(9):
        for j in range(n):
            faces.append((k*n+j,k*n+(j+1)%n,(k+1)*n+(j+1)%n,(k+1)*n+j))
    mesh=bpy.data.meshes.new(name); mesh.from_pydata(verts,[],faces); mesh.update()
    obj=bpy.data.objects.new(name,mesh); bpy.context.collection.objects.link(obj)
    obj.data.materials.append(mat)
    for poly in mesh.polygons: poly.use_smooth=True
    return obj


def export_comparison(path, model, snapshots, surfaces):
    bpy.ops.object.select_all(action="DESELECT")
    objects=[]
    for i,(name,poses) in enumerate(snapshots.items()):
        offset=Vector((i*2.0,0,0))
        color={"initial":(.35,.55,.75,1),"passive":(.85,.35,.24,1),
               "gentle":(.8,.65,.23,1),"engaged":(.2,.7,.48,1)}[name]
        mat=bpy.data.materials.new(name); mat.diffuse_color=color
        mat.use_nodes=True
        mat.node_tree.nodes.get("Principled BSDF").inputs["Base Color"].default_value=color
        for b in model.bodies:
            a,c=endpoints(b,poses[b.index])
            objects.append(capsule_mesh(name+"_"+b.primary,a,c,b.radius,mat,offset))
        for s in surfaces:
            objects.append(box(name+"_"+s["name"],Vector(s["center"])+offset,s["size"]))
        objects.append(box(name+"_floor",offset+Vector((0,0,-.035)),(1.8,2.5,.07)))
    bpy.ops.object.select_all(action="DESELECT")
    for o in objects: o.select_set(True)
    bpy.context.view_layer.objects.active=objects[0]
    bpy.ops.export_scene.gltf(filepath=str(path),export_format="GLB",use_selection=True,
                              export_animations=False)
    for o in objects: bpy.data.objects.remove(o,do_unlink=True)


def main():
    args=arguments()
    root=args.addon_root.resolve()
    if not (root/"better_ragdoll"/"solver.py").is_file():
        raise SystemExit("Expected --addon-root to contain better_ragdoll/solver.py")
    sys.path.insert(0,str(root))
    addon=importlib.import_module("better_ragdoll")
    addon.register()
    from better_ragdoll.model import build_model, neutral_pose
    from better_ragdoll.solver import Solver, Params
    from better_ragdoll.simulate import build_bvh
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    obj=synthetic_rig()
    cases=CASES if args.case=="all" else (args.case,)
    out=args.out.resolve(); out.mkdir(parents=True,exist_ok=True)
    info=dict(blender=bpy.app.version_string, source=str(root), seconds=args.seconds,hz=args.hz,
              damping_ratio=args.damping, fixture="synthetic metric skeleton/capsules",
              external_drives=False, soft_surface=False,
              glb_layout_x_m={name:i*2 for i,name in enumerate(("initial",*MODES))},
              cases={})
    for case in cases:
        model=build_model(obj,obj.better_ragdoll)
        initial=seed_pose(model,case,neutral_pose)
        initial,surfaces=setup(model,case,initial)
        coll=bpy.data.collections.new("colliders_"+case); bpy.context.scene.collection.children.link(coll)
        for s in surfaces:
            o=box(s["name"],s["center"],s["size"])
            for c in list(o.users_collection): c.objects.unlink(o)
            coll.objects.link(o)
        bpy.context.view_layer.update()
        bvh=build_bvh(coll,bpy.context.evaluated_depsgraph_get(),set())
        snapshots={"initial":initial}
        report=dict(surfaces=surfaces, initial=snapshot(model,initial,surfaces), modes={})
        for name,tension in {**MODES,"engaged":args.engaged}.items():
            poses,result=run(model,initial,surfaces,bvh,Solver,Params,tension,args)
            snapshots[name]=poses
            report["modes"][name]=result
            print(f"{case:7s} {name:7s}: pelvis z={result['pelvis_m'][2]:.3f} m, "
                  f"peak late speed={result['peak_body_speed_last_0p3s_m_s']:.3f} m/s",flush=True)
        if not args.no_glb: export_comparison(out/(case+".glb"),model,snapshots,surfaces)
        for o in list(coll.objects): bpy.data.objects.remove(o,do_unlink=True)
        bpy.data.collections.remove(coll)
        info["cases"][case]=report
        (out/"report.json").write_text(json.dumps(info,indent=2,allow_nan=False)+"\n")
    print("Finished:",out/"report.json",flush=True)


if __name__=="__main__":
    main()
