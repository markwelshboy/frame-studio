# Character geometry pilot (SAM 3D Body / MHR)

Standalone experiment; no Frame Studio UI, spa scene, Poseography or pod provisioning changes. The local machine keeps inputs and outputs. The existing ComfyUI tunnel transports the temporary GPU work. Only submit images you have permission to process on the remote worker. The remote input/output files remain there until you remove them or dispose of the pod.

## Worker setup

On the pod (separate from your local checkout), install the shape-profile nodes if not already present:

```bash
cd /workspace/ComfyUI
git clone https://github.com/Burgstall-labs/ComfyUI-SAM3D-BodyMod custom_nodes/ComfyUI-SAM3D-BodyMod
hf download Comfy-Org/sam-3d-body detection/sam_3d_body_dinov3_bf16.safetensors --local-dir models
```

Check the upstream README, model terms and any dependency instructions for the exact versions deployed. The model may require accepting terms/authentication in Hugging Face. Do not blindly upgrade a working production ComfyUI environment: use a trial pod if native SAM 3D Body nodes are unavailable. Restart ComfyUI after installing the nodes. Native SAM 3D Body and BuildPoseFile support are required; the standalone SAM3D-HMR-App is not needed for this particular route.

On the local machine, keep the usual `rpods --tunnel ip vlm` terminal running, with the intended pod pinned for the whole run. Do not repoint the tunnel during submission or retrieval. The coordinator uses the ComfyUI HTTP endpoint (default 127.0.0.1:47960), not a newly looked-up vcp target.

```bash
cd ~/git/frame-studio
git pull --ff-only
python3 -m venv ~/.venvs/frame-character-pilot
~/.venvs/frame-character-pilot/bin/pip install Pillow
PY=~/.venvs/frame-character-pilot/bin/python
$PY character_pilot/pilot.py check
```

## Input set

Prepare 3–5 consented, same-dimension, full-body pictures of one adult character, preferably front, side, rear and 3/4, neutral fitted clothing, little perspective distortion, whole head and feet in frame. Normalize EXIF orientation, letterbox rather than stretch. Use the same actual character for calibration and enter measured standing height in metres. A standing driver should be upright, feet together or close, no bent knees or camera tilt. A prone reference can be a different person; only its pose is used. The optional Poseography driver is a clean image of the desired pose with all visible body parts rendered; no text, grid, or multiple views in the same image. It is recovered using SAM 3D Body, NOT a direct SMPL-H-to-MHR retarget. Prefer a view where prone vs supine and head orientation are obvious.

Example (replace paths/height):

```bash
DATA="$HOME/frame-studio-data/character-pilot"
$PY character_pilot/pilot.py run \
  --ref "$DATA/front.png" "$DATA/side.png" "$DATA/rear.png" "$DATA/three-quarter.png" \
  --standing "$DATA/front.png" \
  --prone "$DATA/prone.png" \
  --poseography "$DATA/poseography.png" \
  --height-m 1.68 \
  --out "$DATA/trial-01"
```

This validates inputs and required worker nodes; no files are uploaded until you repeat with `--submit`. Omit the Poseography option if not ready. Each output directory must be new and outside the Git checkout. `--fit-iterations 0` (default) avoids optional silhouette refinement against potentially incorrect backgrounds; if reference masks are clean, a subsequent separate pilot may test silhouette fitting.

After submission, the script records the API prompt, source file hashes, server response ID, history and downloaded artifact hashes. It checks GLB container metadata for a 127-joint MHR skin, a skinned mesh and animation. If interrupted, retrieve without resubmitting while the original pod/tunnel is still live:

```bash
$PY character_pilot/pilot.py resume "$DATA/trial-01"
```

The same local URL can lead to a different pod after tunnel changes; URL validation is not pod identity verification. Do not resume against a replacement pod. If submission ID was not recorded, inspect the original queue/history before retrying.

## Calibrate in Blender

Inspect the standing GLB first. It must actually stand along Blender Z with the full head and feet included. The scale estimates metric stature from its evaluated posed mesh, not a tape measurement of the skeleton or a pose-independent anthropometric fit. All poses receive one uniform factor.

```bash
blender --background --python-exit-code 1 \
  --python character_pilot/calibrate_blender.py -- "$DATA/trial-01"
# after confirming the standing reconstruction is upright:
blender --background --python-exit-code 1 \
  --python character_pilot/calibrate_blender.py -- "$DATA/trial-01" --confirm-standing
```

This produces separate .blend files under trial-01/blender with the original rig, posed geometry, metre units, a uniform parent scale and a measurement report. Append the armature, mesh and metric root hierarchy into a copy of the spa scene; manually align head to the table hole/selected head support, torso/hips to the cushion and arms to the table. Source camera-relative global orientation still needs manual correction. Do not rescale individual poses independently. Fitted garments, realistic skin/contact deformation, facial expression and cushion compression are not yet solved in this pilot.

## Go/no-go

Compare the standing body with the known height and proportions (head, shoulders, arm reach, torso and pelvis); inspect both prone results with identical camera angles and the actual table. Record whether prone/supine orientation and head/hand position survive. Render the same wide and tight 1024px crops with the character geometry in place, then test your existing Krea identity edit with identical prompts, references and sampler settings. Compare against the previously successful real-person plate and blank mannequin. Look for pose, scale, hand placement, background changes and how early the sampler develops a recognizable person.

The saved GLBs are reusable posed assets. The shape profile itself is currently shared in the API graph and recomputed from the same reference set for later runs; no raw MHR shape-profile serialization is implemented. Single- and multi-view fits are estimates, not a calibrated body scan. Blender's metric scaling does not correct shape errors. Direct SMPL-H/MHR retarget, reusable profile coefficients, contact solver and a local character library UI are follow-up work after evidence from this experiment.

## Tests

```bash
cd character_pilot
python3 -m unittest -v
```

Tests cover graph sharing, loader preflight, GLB header checks and history parsing. Live ComfyUI execution requires the actual worker and reference photographs.

Upstream: [SAM 3D Body](https://github.com/facebookresearch/sam-3d-body), [MHR](https://github.com/facebookresearch/MHR), [BodyMod](https://github.com/Burgstall-labs/ComfyUI-SAM3D-BodyMod), [Poseography Studio](https://github.com/markwelshboy/Poseography-Studio).
