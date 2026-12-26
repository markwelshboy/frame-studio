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

Only Run submits to the GPU. Each batch uses one API prompt with shared
model loader, cached predictions and (when applicable) shape profiles.
No Blender or diffusion stage is involved. This is diagnostic extraction,
not multi-view pose fitting: the current extractor predicts one pose at a
time. The shared shape profile does not combine camera observations into a
single standing pose.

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
and verified GLB hashes. The API prompt and returned history are retained.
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
