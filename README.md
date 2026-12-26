# Frame Studio 0.2

Local-first camera exploration and Blender → Qwen Image 2.1 plate generation with a V2.4 project adapter. Source code and private scene assets are intentionally separate.

## Start on ddraigPC (WSL / Linux)

Clone this **code-only** repository on your local machine, never on the pod:

    git clone https://github.com/markwelshboy/frame-studio.git
    cd frame-studio

### One-time project import

Import the original, private `frame_studio_v0.1.zip` (or point at the existing unpacked v0.1 folder):

    ./run.sh --import-project /path/to/frame_studio_v0.1.zip

The importer copies the Blender scene, base camera metadata, prompt and workflow templates, and extracts the embedded browser meshes and plate thumbnails into local project data. It does not copy or execute the old application code. An identical reimport is safe; different assets require a new `--data` directory. Existing shots, queue records and scene snapshots are left intact. The import exits without starting the server.

Then start the app:

    ./run.sh

The launcher creates a Python virtual environment and installs NumPy and Pillow the first time. Requires Python 3.11+, a modern WebGL browser, and Blender for local renders (previously tested with 4.3.2). Alternatively:

    python3 -m venv .venv
    .venv/bin/python -m pip install -r requirements.txt
    .venv/bin/python app.py --import-project /path/to/frame_studio_v0.1.zip
    .venv/bin/python app.py

Open **http://localhost:8766**. Use one instance per project data directory. Pass --blender /path/to/blender if Blender is not on PATH. Use `--data /path/to/project-data` for both import and launch, or set `FRAME_STUDIO_DATA_DIR`. If neither is specified, the default is `$XDG_DATA_HOME/frame-studio/spa-v24` (falling back to `~/.local/share/frame-studio/spa-v24`). The existing v0.1 default is unchanged on a standard system.

To update the application later, stop it and run `git pull --ff-only` from the cloned repository. You do not need to reimport the project for code updates.

## Connect the existing pod

In a separate shell run your existing pod-runtime command:

    rpods --tunnel ip vlm

Leave it running. Its documented mapping is localhost:47960 → pod:8288. Frame Studio uses that endpoint directly. No new Comfy tunnel or pod-runtime changes. Override with --comfy-url http://127.0.0.1:47960.

### Blender execution

The browser viewport is local WebGL and needs neither a running Blender process nor a pod. The render backend can use:

* Local headless Blender, CPU by default. Optional --device CUDA or --device OPTIX selects a supported local GPU.
* Remote headless Blender on the L40S. Use a compatible Blender 4.3+ Linux build on the pod with Cycles OptiX support. The default executable is /opt/blender/blender (override using --remote-blender or FRAME_STUDIO_REMOTE_BLENDER). Configure an OpenSSH alias in your local ~/.ssh/config using the pod's SSH host, port and identity (the same endpoint rpods uses). For example, with an alias spa-pod:

      ssh -o BatchMode=yes spa-pod '/opt/blender/blender --version'
      ./run.sh --ssh-target spa-pod --remote-blender /opt/blender/blender --device OPTIX

  Or use your existing pod-runtime VCP target (recommended on ddraigPC):

      vcp target
      ./run.sh --vcp-target active

  `--vcp-target` alone is shorthand for active; `--vcp-target rp-krea2-wait-1` selects a named target. Reads `VCP_CONFIG` (default `~/.config/vcp/config.json`) once at startup, capturing the target name, pod ID and the full SSH argument list in memory. The remote device defaults to OPTIX. No changes to VCP configuration are made. Changing VCP's active target, or rewriting/removing its entry, does not redirect the running worker. Restart Frame Studio to select another pod. `FRAME_STUDIO_VCP_TARGET=active` is an equivalent environment default; do not combine it with `--ssh-target`. A missing or invalid requested target fails at startup rather than falling back to another pod.

  Start the existing `rpods --tunnel ip vlm` tunnel to the **same pod** before launching. Frame Studio pins its SSH connection arguments, not the externally managed HTTP tunnel: leave that forwarding process attached to the same pod for the session. If you deliberately repoint localhost:47960, Comfy requests will follow the new listener, not the SSH snapshot. Use distinct local ports and `--comfy-url` for simultaneous pod sessions. The pinned target is shown in the startup log and backend status.

  Replace the executable path with the actual one. SSH is distinct from the Comfy HTTP tunnel; HTTP cannot execute Blender. For a replacement pod, reconnect the tunnel and restart Frame Studio with the desired target, keeping the data directory. The worker streams the exact scene, script and manifest over SSH, uses a temporary directory, streams outputs back, and removes that directory on exit. It does not install software or modify the pod's Comfy directory.

## Character Lab (local)

The **Character Lab** tab reads completed SAM 3D Body pilot trials, independent
of the render queue and remote Blender/ComfyUI. Install the pinned Three.js
dependency once from the repository root (Node.js / npm required only to install):

    npm ci --prefix character_pilot/viewer

Restart Frame Studio and open `http://localhost:8766/characters`. Existing
users of the Characters viewer need no new dependency. The lab discovers trials
containing `manifest.json` and `standing.glb`, `prone.glb`, and/or
`poseography.glb` under `~/frame-studio-data/character-pilot`. Override with
`--character-data /path/to/character-pilot` or
`FRAME_STUDIO_CHARACTER_DATA_DIR`. References must be inside that root
(including after resolving symlinks). No character assets are uploaded.

### Character Lab V2 — pose, library and placement

* **Pose** is the default inspector. SAM3D Body MHR (127 joints) maps automatically using native joint indices and
  verified hierarchy, including ComfyUI numbered GLBs. All 127 native MHR joint labels
  are available in the Joints and mapping lists. If automatic detection fails,
  the mapping panel displays the reason and can copy the joint/parent diagnostics.
  Other rigs use name matching.
  Click any role under Rig mapping to locate its joint or select another in the viewport. Mapping
  is retained in saved revisions. Drag wrist/ankle points for two-link IK, or
  elbows/knees to steer their bend plane. The solver preserves segment lengths
  and applies an approximate flexion range; it is not a full-body anatomical
  solver. Head/neck/torso and individual joints use body-axis rotation buttons.
* Move controls use character-relative directions; mirror and copy limb use
  the current anatomical sagittal plane. Pin hands/feet to world targets while
  semantic posing (only reachable targets can be held). Global placement and
  fresh poses clear pins; the advanced FK editor remains unconstrained.
  Undo/redo covers edits in the current reconstruction.
* Pose seeds offer standing, prone, supine, seated and side lying. Start from
  standing for best results; seeds adjust major limbs and body orientation,
  not all detailed joints or fingers. Select arms/legs only and blend for local
  changes. Save a shared named preset; it stores semantic joint rotation
  deltas relative to GLB default and an anatomical world frame, not mesh or
  body size. Matching bone names and compatible rest axes are required;
  inspect any cross-character result. Poseography GLB reconstructions already
  appear in the reconstruction list and can be corrected/saved here.
* Presets are JSON in the local character root's `pose-library/` directory;
  import/export native library JSON for backup and transfer. No assets or JSON
  are committed to Git. Saved revisions remain source-hash-bound.
* **Place** supports floor, the metadata-informed table, a generic bed and
  chair-seat proxy. Select orientation, anchor (pelvis or head/face aperture)
  and Align to anchor, then tune centimetre translations and pitch/yaw/roll.
  Snap aligns the lowest mesh vertex over the support; the head anchor is
  the head joint, not a calculated facial contact point. Chair uses only a
  seat plane, not backrest collision. These are local lab supports, not an
  arbitrary object picker in the room. Export GLB includes only the posed rig
  in lab coordinates. Gravity, cushion compression, soft-tissue settling,
  actual scene object placement and rendering integration remain future work.

Run the local synthetic rig regression after installing Three.js:

    node tests/test_character_rig.mjs
    python -m unittest discover -s tests -q

### Align and inspect

* Select a pose and use Orbit, Front, Rear, Left, Right or Top. The named
  orthographic views are glTF axes, not inferred anatomical directions.
* **Place**: pitch X, yaw Y, roll Z in degrees; translation in centimetres.
  Rotation is around the original posed mesh bounding-box centre, with Euler
  order YXZ. The initial placement centres the body in X/Z, with its lowest
  point on the grid. Global rotation/translation and joint offsets do not
  modify the source file.
* **Joints**: search by bone name/index or click a joint marker, then adjust
  local XYZ rotation offsets in degrees. The deltas are applied to the
  selected pose basis; descendant bones follow. Parent segment length and
  height above the selected surface are displayed. This is direct FK editing,
  not inverse kinematics, joint-limit enforcement or anatomical simulation.
* **Reconstructed** samples the first clip at time zero. **GLB default** uses
  initial node transforms before animation; do not assume this is a neutral
  T/A pose. **Show source** compares the reconstruction at the same placement
  and scale but without global/body joint rotation corrections. **Refs** shows
  pose driver and character reference images.
* Toggle **Floor** or **Table**, then **Snap to surface** to align the lowest
  body vertex over the support. The table uses the imported `scene/room.json`
  dimensions (V2.4: 2.10 × 0.85 m, top 0.78 m) with a simplified pad and face
  aperture. It is in local lab coordinates (long axis Z, head +Z), not room
  placement; the top height is adjustable. Clearance is the minimum
  vertex-to-plane distance over the footprint excluding the aperture, not a
  collision solver. Use transparent pad and orthographic views to inspect gaps
  and intersections. No automatic tissue/cushion deformation.

### Calibrate, save and export

1. Inspect standing from the side and front. Correct overall tilt, then
   neck/spine/knee alignment as needed. Keep raw dimensions visible if desired.
2. Click **Calibrate corrected height** and confirm an upright stance. The
   unscaled corrected vertical extent becomes the trial-wide height basis;
   target height remains the manifest's measured value. This avoids using the
   hunched pose as the only calibration reference. The previous original basis
   remains available; **Load calibration posture** restores the alignment
   used for calibration. Neither option asserts anatomically accurate bone
   lengths.
3. **Save revision** writes a new immutable JSON under
   `<trial>/character_lab/revision-*.json`, with source GLB SHA-256, offsets,
   support settings and the calibration basis at save time. Shared calibration
   lives in `<trial>/character_lab/calibration.json`. Loading a revision uses
   the current shared calibration and warns if it differs from the saved basis.
   Revisions whose source GLB changed cannot be loaded. Save before switching
   poses; unsaved edits are not automatically committed.
4. Select prone and align it to the table with the same metric scale. Export
   the currently edited pose via **Export GLB**. The browser creates a
   neutral-material, skinned GLB with current transforms and no animation,
   support pad, unrelated helpers or joint markers. No Blender installation is
   needed; import the GLB into Blender for further work. GLB export uses the
   current lab placement and scale, not the scene's table transform. It is not
   yet inserted into camera/plate render jobs.

Character input, revisions and generated assets stay outside Git. The browser
dependency is served locally. The original GLBs, reference photos and manifest
are never rewritten.

## Explore and queue

* Drag with pan/tilt, roll, truck/boom, dolly, or arc/orbit. Click the plan to choose a pivot or use the table/bath/arch presets. Clamp is room bounds only, not collision detection. Shift-scroll changes lens; scroll dollies. Numerical controls are available.
* Choose an aspect ratio, absolute width/height and horizontal/vertical FOV preservation. Save a shot to create a new camera revision. Double-click the title to rename; select shots to batch stage. Base A–D shots are retained.
* **Blender draft**: aligned scene render and passes at approximately 512 pixels long edge. **Qwen preview**: the same render then Qwen geometry-edge originator. **Production plate**: approximately 2048 pixels long edge and more Blender samples. The Output dropdown lists the actual computed width × height for each option, including 1024, 2048 and 4096 long-edge targets; the shot-size option uses exact dimensions. Changing a pipeline resets Output to that pipeline's default. Only Staged rows can be edited. Use Stage 2K on a completed lower-resolution render to create a new, editable Production plate job with the same camera, scene snapshot, prompt and seed. Qwen sizes must be divisible by 16, so presets maintain the exact rational aspect and select the nearest compatible long edge (512×288 for 16:9, 384×480 for 4:5). Bounds 64–4096px. Unusual irreducible ratios may be incompatible; choose a standard ratio or aligned shot size.
* Click a queue row name/status to edit prompt and seed, inspect errors and open render artifacts. Use Copy error on a queue row or in the job details to copy the stored diagnostic; the error.log artifact contains the traceback for failed jobs. Custom cameras get a view-neutral room prompt; base views keep their view-specific prompts. Queue entries are frozen once submitted.
* Run staged jobs starts the sequential worker. Click a rendered shot in the library to open its newest matching Qwen plate (or Blender RGB for a draft-only shot). Live scene is always available for reframing; camera moves return to the live view. The saved-image tabs display the artifact's actual resolution, and the version selector switches between matching renders of the same camera, including previews, production plates and archived jobs. Clearing completed rows archives them but retains render links and files.
* Character trial/full insertion are not enabled: they require your actual insertion/inpaint workflow, identities and masks. No simulated jobs.

## Generation details

Blender uses the requested camera matrix, horizontal FOV, principal point offset, exact aspect and curtain state. It checks the actual projection of the optical axis and focal length. Native Z, object ID, normal and albedo are exported. The geometry-edge map uses the V2.4 ID discontinuity, relative depth jump >1.2%, normal difference >0.23 rules. Depth PNG is a visualization; z.npy is native metric Z. CPU RGB is raw Cycles (denoiser disabled for stripped distro builds); the OPTIX backend enables OptiX denoising. It is not the older cleaned/graded RGB and never drives Qwen conditioning.

The Qwen graph is copied from your successful V2.4 production templates: Qwen Image 2.1 BF16, Qwen3VL W4A8 encoder, existing VAE, Fun ControlNet Union patch, geometry edges only, strength 1 / 0–1 schedule, empty SD3 latent, Euler/simple, 30 steps, denoise 1.0, seed 42 default. No RGB reference/latent experiments. It patches filename, size, prompt, seed and output prefix, and removes the legacy model_patches/ category prefix from ModelPatchLoader names in both API and embedded UI workflows. The imported templates themselves remain untouched. The custom text encoder resolution widget is set to requested long edge, matching original 2048 square baseline; new aspects and 512px generation need validation on your pod. Native PNG workflow metadata is requested via extra_data.extra_pnginfo.workflow; API json, UI workflow and actual Comfy history remain separate local files regardless.

## Local storage and pod lifecycle

Default `~/.local/share/frame-studio/spa-v24/` (outside the checkout):

    project/                private, imported source assets
      scene/               Blender file and camera/room metadata
      prompts/             view prompt templates
      workflows/           Comfy API and UI graph templates
      browser_assets.json  preview images and compressed viewport meshes
    state.json              saved cameras and job/status records
    scenes/<sha256>.blend   local immutable scene copy
    jobs/job-.../
      render_spec.json     exact shot, dimensions, camera matrix, intrinsics, prompt
      projection.json      Blender measured calibration
      rgb.png              Blender render
      geometry_edges.png   Qwen conditioning
      depth.png, normal.png, albedo.png
      z.npy, id.npy, normal.npy, albedo.npy
      prompt_api.json, workflow.json, submission.json
      qwen.png             exact downloaded bytes from ComfyUI
      comfy_history.json   execution metadata
      blender.log, error.log (if failed), artifacts.json (SHA-256 receipts)

Back up the data directory. Git tracks only application code, documentation and synthetic test fixtures. Do not copy private source assets, rendered outputs, or workflow captures into the checkout. The .gitignore is defense in depth, not a privacy boundary.

This version retains the V2.4-specific scene adapter (curtain object names, room bounds, pivot presets and existing Comfy template mappings). A future reusable project manifest can generalize those without changing the local coordinator/remote worker split, making integration into Image Playground straightforward. Removing a queue row does not delete files. Active jobs cannot be interrupted from Frame Studio (the Comfy worker could be shared); queued jobs can be removed before execution.

A confirmed Comfy prompt ID persists immediately, together with the VCP target metadata when selected. Restart resumes history/download for that ID; a recorded VCP submission cannot be retrieved using a different snapshotted pod ID or endpoint. Reconnect its original target and tunnel, or stage a retry. Temporary connection errors leave the known prompt waiting. If a pod was destroyed, its queue/history cannot be recovered; the job will fail after checking. Use Resume retrieval if the original pod becomes reachable, or Stage retry for a new job ID. An interrupted render or uncertain POST is never automatically resubmitted. Inspect the original Comfy queue before retrying. Initially offline Qwen jobs fail quickly before rendering; use Blender draft offline or stage and run when connected.

The app binds to loopback and has no multi-user authentication. Do not expose publicly. No browser direct cross-origin Comfy calls.

## Tests

    .venv/bin/python -m unittest discover -s tests -v

Camera calibration, exact-ratio sizing, state/restart behavior, upload/submit/download graph construction and v0.1 project migration are tested using synthetic local fixtures and a mock ComfyUI API. Earlier development exercised a real CPU Blender non-square render. The inline UI regression checks can be run with `node tests/test_ui.js` (Node.js, no browser or private project assets required). They exercise resolution changes, completed-row promotion availability, the saved-image viewer and render-version selection. A real high-resolution Qwen render on the pod remains the integration acceptance test.

## Optional extraction diagnostics

For controlled SAM3D Body viewpoint, FoV and shape-fitting comparisons, see [Extraction Debug](character_pilot/extraction_debug.md). This temporary view is off by default; add `--extraction-debug` to your normal launch only while diagnosing character extraction.
