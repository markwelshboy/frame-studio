# Temporary extraction diagnostics

Enable only when investigating SAM3D Body / MHR recovery, using the same
local Frame Studio project and existing ComfyUI tunnel. For example:

```sh
cd ~/git/frame-studio
git pull --ff-only
./run.sh --vcp-target --extraction-debug
```

Alternatively add `--extraction-debug` to your normal launch command or
set `FRAME_STUDIO_EXTRACTION_DEBUG=1`. In Character Lab, the new
**Extraction Debug** navigation link opens the isolated view. Without the
flag, its API, page, and assets are disabled. The Character Lab's existing
pose controls and original trial remain unchanged.

Choose the existing character trial and four distinct full-body source
references (front, left/profile, rear, three-quarter). Check the thumbnails
before submitting. The filename matching is only a convenience, not
automatic viewpoint recognition.

Run in this order:

1. **A: viewpoint** — four independent raw predictions at automatic FoV.
2. **B: FoV** — front and left independently, each at Auto (0), 15, 20, 25,
   30 and 40 degrees. This tests the node's FoV input, not calibrated camera
   intrinsics. Auto is the node's default behavior.
3. **C: shape** — choose the best pose driver and tested FoV. Compare raw,
   shape only, shape plus proportions, and shape plus proportions with 24
   fit iterations. Shape profile input is the same four references at
   Auto FoV; the fit-iteration variant uses the node's inferred border
   mask rather than a supplied segmentation mask. All references must have
   identical pixel dimensions for this batch.

4. **D: multi-view neutral reconstruction** — run C twice with Auto FoV,
   once front and once left. D offers the latest matching front/left shape
   + proportions pair for each identical source snapshot and model. Existing
   results are reused; no GPU, tunnel, Blender, or new inference is required.
   Select the pair and click **Reconstruct locally**. It copies the two
   original GLBs and produces unscaled and known-height-calibrated variants.

A–C submit to the GPU only when Run is clicked. Each of those batches uses one API prompt with shared
model loader, cached predictions and (when applicable) shape profiles.
No Blender or diffusion stage is involved. This is diagnostic extraction,
not multi-view pose fitting: the current extractor predicts one pose at a
time. The shared shape profile does not combine camera observations into a
single standing pose. D experiments with local two-view pose correction rather than actual multi-camera 3D fitting.

Compare any two successful outputs or the original standing reconstruction.
Front, side and rear views use a shared orthographic scale in raw GLB units.
Only horizontal yaw (from the verified MHR hip axis) and translation to a
common floor/pelvis origin are removed. No pitch correction, spine adjustment,
or independent scale normalization is applied. Head offset is the signed
horizontal distance of the head joint from the pelvis joint along anatomical
forward, not a clinical measure of posture.

All artifacts are under the local character data root:
`_extraction-debug/<run-id>/`. The manifest includes source snapshots
and SHA-256 hashes, model name, candidate parameters, target, prompt ID
and verified GLB hashes. The API prompt and returned history are retained for A–C. D stores parent run IDs, source hashes, and geometric diagnostics instead.
Source copies and GLBs are private local data, not Git content. The source
trial and its standing calibration are not edited.

A failed or interrupted batch with a confirmed prompt ID can be retrieved
from the original pinned VCP worker if history still exists. No automatic
resubmission occurs after restart. Unpinned tunnels cannot safely establish
worker identity for resume. If a pod has been destroyed, re-run as a new
batch. The current implementation retrieves available GLBs from completed
ComfyUI history (not per-node streaming while the prompt is running).

Once we have a reliable extraction strategy, remove the debug flag from
the usual launch and integrate only the winning method into the normal
character acquisition flow.

## How Batch D works

D uses the front shape + proportions GLB as the immutable shape/bone
length source, and the side shape + proportions GLB as a sagittal pose
guide. Anatomical hip axes are yaw-aligned; front coronal direction and
side sagittal direction are fused in hierarchical MHR limb/spine aims.
Paired arms and legs use shared side-view directions where feasible, to
reduce near/far-side ambiguity. Short clavicle offsets retain the chest
attachment. Feet retain the original front world orientations; the
evaluated mesh is translated to the floor, then separately uniformly scaled
to the trial's known height. The GLB mesh, bind matrices, morph targets and
animation data remain intact. This is a bounded direction-fusion pilot,
not a full inverse-rendered multi-camera optimizer, contact/IK solve, or
re-estimation of body shape. It rejects incompatible standing drivers and
large individual corrections instead of silently extrapolating.

Compare the four artifacts, especially feet, hands, shoulders and back.
The run manifest includes raw and final dimensions, signed head offsets,
coronal/sagittal inclination, shoulder and ankle height differences,
approximate left/right sole clearance and scale factor. These are model
diagnostics, not clinical measurements. Calibrated GLB is for evaluation;
D never replaces the trial's standing GLB or adjusts Character Lab saved
calibration/pose data.

### Adopt the validated standing body

Open the completed Batch D history entry and choose **Use as canonical body**.
This explicitly copies the verified **unscaled** fused GLB into the private
trial's `canonical/<sha256>.glb` and atomically updates `canonical.json`.
Character Lab opens Canonical standing by default after refreshing its
catalog. The known height is applied once, using the fused standing mesh;
manual canonical recalibration is independent of the original standing/prone
calibration. Original reconstructions and revisions remain selectable and
unchanged. A different adoption retains previous content-addressed GLBs;
revisions from a different canonical source are marked stale, not silently
retargeted. Nothing is uploaded to a worker or committed to Git.
Use the existing pose library on the canonical rig to explore poses; legacy
prone and other extracted poses are not automatically transferred to it.

### Transfer extracted poses onto the canonical body

After adopting a canonical body, return to Character Lab. Under
**Reconstruction**, select a local Prone (or native MHR Poseography) driver
and click **Transfer to canonical body**. This also works with Extraction
Debug disabled, and does not need a pod.

The result is a separate **Canonical · Prone** (or Poseography) entry.
It can be inspected from all views, edited, saved as a revision, or exported
as a GLB. The source reconstruction remains selectable for comparison.
Transfer uses each driver bone's world rotation relative to its bind axes,
then expresses it in the canonical bone's bind axes and parent frame.
All bone offsets, skin weights, mesh/morph data, and canonical calibration
are retained. The result keeps driver orientation (including any
perspective-induced slope), but is centered and grounded using the evaluated
mesh rather than the original camera translation. It is not yet a surface
contact or cloth/body deformation solve; inspect it before using Place/Stance.
Existing canonical morph weights are retained, not recomputed for new poses.

Only matching native, unscaled 127-bone MHR GLBs are supported at this
stage. Generic SMPL/SMPL-X or other skeletons require a separate retargeter.
The local trial's `pose_transfers` folder contains content-addressed GLBs
and provenance pointers for each driver; original GLBs and revisions are
never overwritten. When adopting a different canonical body, regenerate
transfers; the old files stay on disk. If the driver changes, click Transfer
again; revisions of a previous output become stale instead of silently
binding to changed geometry.
