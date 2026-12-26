# Character Lab: static stance (pilot)

This is a local-browser geometric and static contact solver, not a replacement for
active-ragdoll or soft-body physics. It does not require Blender or a pod to run.

1. Open a calibrated character, map the semantic joints, and start from a saved
   pose or a built-in standing, squat, wall brace, prone or seated seed.
2. In **Place**, choose floor, wall, table, bed or chair. Adjust the surface
   and position/orient the character near it.
3. In **Stance**, select the intended supporting regions and surfaces. Defaults
   are a starting point, not mandatory: feet for standing, feet and hands for
   bracing, pelvis for sitting (with feet on floor), pelvis and chest for lying.
   Add other contacts when required.
4. **Capture anchors** records the projected contact locations in surface-local
   coordinates. They continue to follow a surface when its position changes.
   Clear semantic bone pins before solving; the separate surface anchors
   are the constraints used by this solver.
5. **Check pose** measures evaluated skin contact and estimates whether contact
   forces can balance gravity and net torque. Green dots indicate contact,
   blue dots are captured anchors, orange indicates estimated COM. The green
   hull shows horizontal projected support only, not wall support feasibility.
6. **Solve stance** tries small root/limb adjustments with optional balance
   assistance. The depth adjustment is a requested root-height offset (not
   muscle activation): negative is lower, positive is higher. If no acceptable
   local correction is found, the original pose remains unchanged. Save only
   after visually inspecting the result. Undo/redo and pose revisions include
   stance settings and surface anchors.

Friction is a dimensionless modeling assumption, not a measured material value.
Normal loads are approximate fractions of body weight; wall normal loads are
horizontal. Force residual is normalized by body weight, moment residual by
body weight multiplied by one metre. Contacts use nearby skinned vertices
and approximate region landmarks, not joint positions alone. The floor is
infinite; the wall and pad are finite. The massage table aperture is excluded
from the top contact area.

## Scope and limitations

This pilot tests external static force/moment feasibility with unilateral
frictional contacts and an estimated segment COM. It is not inverse dynamics:
individual joint torque limits, muscle activation, compliant contact, self
collision, joint-specific range-of-motion limits and deformation of bodies
or upholstery are not physically solved. A pass means the approximate external
contact constraints are met, not that a human could necessarily hold the
pose. A failure can mean the local pose search was insufficient. The solver
is synchronous and mesh resolution affects its runtime.

Next: test actual calibrated character rigs, calibrate joint-axis/contact
mapping, add regional posture compliance with contact-preserving objectives
and torque/effort estimates; separately model localized pad/body deformation.
