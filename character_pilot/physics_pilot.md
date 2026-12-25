# Character Lab: gravity and stance pilot

This is a disposable **solver evaluation**, not the production Character Lab
solver. It uses a synthetic 1.75 m / 70 kg test character, 19 capsule bodies,
and the external Better Ragdoll Blender add-on (GPL-3.0-or-later).
No character references, MHR meshes, scene assets, or add-on source are included.
The add-on's private Python interfaces are version-pinned for this test.

## Run on a Blender worker

Use a separate directory from ComfyUI and Frame Studio data. On the pod:

```bash
mkdir -p /workspace/character-physics
cd /workspace/character-physics
git clone https://github.com/Volko61/better-ragdoll.git
git -C better-ragdoll checkout --detach b7f5fdcd8f93ee7f7fc417c5db3dd8fc74a12c24
# Copy physics_pilot.py from frame-studio/character_pilot/ into this directory.
/opt/blender/blender --background --threads 2 --python-exit-code 1 \
  --python physics_pilot.py -- \
  --addon-root "$PWD/better-ragdoll" --out "$PWD/results"
```

This is CPU physics; a GPU or OptiX is unnecessary. Can also run on any
compatible local Blender. No ComfyUI restart or install into its Python
environment. The script creates no persistent add-on configuration.

Options: `--case prone|wall|squat|seated|all`, `--seconds 3`,
`--hz 120`, `--engaged 300`, `--damping .85`, `--no-glb`.
Rerun into a different output folder when comparing parameters.

Copy the results back to local data storage before disposing of the pod.
Each case GLB is a side-by-side comparison (left to right along Blender X,
2 m apart): initial blue, passive red, gentle yellow, engaged green.
These are collision shapes, not human skin. Any standard glTF viewer can open
the files. `report.json` contains unshifted coordinates in metres in Blender
Z-up convention, pelvis and COM, per-body center displacement, maximum joint
anchor error, approximate signed gaps to support planes, and late body speeds
and contact names. Positive gap means separation. Table/seat projection
bounds are approximate; a plane gap is not an exact mesh penetration query.
Contacts are observed anywhere in the final 0.3 s window, not necessarily
continuous; upward normals do not distinguish floor from furniture, and wall
normal contact is not a measured support force. A slow collapsed body is
not a successful stance.

## What is being tested?

| Case | Geometry and intended support |
|---|---|
| Prone | Solid 2.10 × 0.85 m slab, top at 0.78 m; no face aperture |
| Wall | Floor plus vertical solid wall intended for bilateral hands |
| Squat | Floor and feet only; no hidden position constraints |
| Seated | 0.45 m high rigid seat, floor |

All three simulations start from the same procedural pose. Passive uses zero
neutral tension but retains soft joint limits/damping. Gentle and engaged use
relative joint-angle spring targets derived from the initial pose. The numbers
are the add-on's squared natural frequency parameter, not muscle force or
material density. Damping ratio controls decay, not steady-state muscle
strength. None of the simulations use the add-on's world-space pose drives,
kinematic pins, or invisible supports. Initial poses are constructed by
forward kinematics and are deliberately *not* balance-optimized.

The upstream solver gives every joint the same tension parameter, so this
pilot does not expose independent regional muscle controls. It models a
rigid body with joint limits, not skin, muscle contraction, clothing or
cushion deformation. Contacts use rigid capsule proxies; it is not an
anatomical validation.

## Baseline on Blender 4.3.2

The pinned dependency was executed headlessly for all four cases with default
parameters (3 s, 120 Hz). Pelvis height in metres (rounded):

| Case | Initial | Passive | Gentle | Engaged |
|---|---:|---:|---:|---:|
| Prone | .944 | .918 | .921 | .923 |
| Wall | .951 | .147 | .145 | .141 |
| Squat | .569 | .125 | .125 | .343 |
| Seated | .584 | .157 | .319 | .588 |

Prone remained on the rigid slab with gentle/engaged tension, whereas the
wall case fell and the squat tipped over. The seated engaged trial retained
pelvis height, but did not fully settle (late peak speed ~.146 m/s).
These results establish the limits of this fixture, not proof that the
add-on cannot hold a carefully balanced pose. Blender 4.5.17 on a pod and the
actual calibrated SAM3D body have not yet been tested.

## Integration gate

1. Retarget the reference skeleton to the calibrated standing MHR rig; preserve
   measured bone lengths and correct root orientation.
2. Author surface-relative contact intentions (feet, palms, pelvis, torso)
   with semantic controls and mirror. Solve for collision-free support and
   static equilibrium before the settling pass. A floor-only stance must
   balance COM over the contact region; a wall stance also needs force and
   friction feasibility, not just projected COM.
3. Evaluate a solver with regional pose-relative stiffness, torque limits and
   compliance; use explicit contact targets/constraints without pretending
   that world-space pins represent muscle force. Retain the original pose
   and present numerical/visual drift for acceptance.
4. Only after validating these, deform proxy skin and furniture separately:
   contact pressures/areas, surface stiffness and damping, compression limits,
   and a rigid substrate. A material-density slider is *not* equivalent to
   elastic stiffness. Use effective compression stiffness for the artist UI.

Better Ragdoll remains an external optional benchmark. No code changes to
the production renderer or UI, no GPL source copied to this repository.
