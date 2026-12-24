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

## Character inspection (local)

The **Characters** tab reads completed SAM 3D Body pilot trials, independent of the
render queue and remote Blender/ComfyUI. Install the pinned Three.js browser
dependency once from the repository root (Node.js / npm required for installation only):

    npm ci --prefix character_pilot/viewer

Restart Frame Studio after pulling the update, then open
`http://localhost:8766/characters` (or click Characters). The existing app and
its camera explorer do not need npm to run.

By default the viewer discovers trial directories containing `manifest.json` and
`standing.glb`, `prone.glb`, and/or `poseography.glb` under
`~/frame-studio-data/character-pilot`. Override with
`--character-data /path/to/character-pilot` or `FRAME_STUDIO_CHARACTER_DATA_DIR`.
References listed in the manifest must also reside inside this configured root
(including after resolving symlinks); files outside it are not served.
The service indexes only the known trial files and those references. A Refresh
button discovers new trials without restarting.

Select a pose, orbit/pan/zoom, or choose an orthographic axis view (glTF Y up:
front looks along −Z, rear +Z; verify facial orientation visually).
Toggle neutral solid/wireframe, mesh visibility, skeleton overlay and a metric
floor grid. Compare the pose driver and character source photos in the right pane.
The viewer samples the first animation clip at time zero and measures only
skinned, evaluated geometry, not the rest pose or unrelated helper meshes.
The known-height preview uses one factor derived from upright standing height
for all poses; disable it to inspect raw glTF units. It does not modify source
models or write calibration files. Confirm the standing orientation manually
before saving the calibrated Blender outputs. No pod connection is required.

All dependencies are served from the local npm installation; character images
and models are not uploaded. Generated files stay outside Git. Use only
authorized local reference photographs.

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

