#!/usr/bin/env python3
"""Local coordinator for a one-character MHR pilot; no ComfyUI modifications."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import struct
import time
import urllib.request
import urllib.parse
import urllib.error
import uuid

MODEL = "sam_3d_body_dinov3_bf16.safetensors"
DEFAULT_URL = "http://127.0.0.1:47960"
NODES = ("LoadImage", "ImageBatch", "SAM3DBody_Loader", "SAM3DBody_Predict",
         "SAM3DBodyMod_DetectShape", "SAM3DBodyMod_ApplyShape", "BuildPoseFile", "SaveGLB")


def write_json(path, data):
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(data, indent=2) + "\n")
    tmp.replace(path)


def request(url, route, data=None, headers=None, raw=False):
    req = urllib.request.Request(url.rstrip("/") + route, data=data, headers=headers or {})
    try:
        with urllib.request.urlopen(req, timeout=60) as res:
            body = res.read()
    except urllib.error.HTTPError as exc:
        raise RuntimeError(f"ComfyUI HTTP {exc.code}: {exc.read().decode(errors='replace')}") from exc
    return body if raw else json.loads(body)


def preflight(url, model):
    info = request(url, "/object_info")
    missing = [name for name in NODES if name not in info]
    if missing:
        raise RuntimeError("Missing ComfyUI nodes: " + ", ".join(missing))
    # Legacy V1 nodes expose [choices, config]; native V3 nodes expose
    # ["COMBO", {"options": choices}]. Never treat the type name as choices.
    spec = info["SAM3DBody_Loader"]["input"]["required"]["model_file"]
    if isinstance(spec, (list, tuple)) and spec and isinstance(spec[0], (list, tuple)):
        models = spec[0]
    elif (isinstance(spec, (list, tuple)) and len(spec) >= 2
          and spec[0] == "COMBO" and isinstance(spec[1], dict)
          and isinstance(spec[1].get("options"), (list, tuple))):
        models = spec[1]["options"]
    else:
        raise RuntimeError(f"Unrecognized SAM3DBody_Loader model_file schema: {spec!r}")
    if model not in models:
        raise RuntimeError(f"Model {model!r} not listed by loader. Available: {models}")
    return info


def make_graph(model, refs, drivers, prefix, fit_iterations=0):
    """refs are uniform-size image upload names, drivers are label -> upload name."""
    if not 3 <= len(refs) <= 5:
        raise ValueError("Use 3–5 reference images")
    if not {"standing", "prone"}.issubset(drivers):
        raise ValueError("Standing and prone drivers are required")
    graph = {}
    def node(kind, **inputs):
        key = str(len(graph) + 1)
        graph[key] = {"class_type": kind, "inputs": inputs}
        return [key, 0]
    loader = node("SAM3DBody_Loader", model_file=model)
    ref_links = [node("LoadImage", image=name) for name in refs]
    batch = ref_links[0]
    for link in ref_links[1:]:
        batch = node("ImageBatch", image1=batch, image2=link)
    profile = node("SAM3DBodyMod_DetectShape", sam3d_body_model=loader, image=batch,
                   preset="real_human", person_index=0, fit_strength=1.0,
                   fit_iterations=fit_iterations, recognition_exaggeration=1.0,
                   fov=0.0, batch_size=1, mask_polarity="auto", auto_mask_threshold=0.08)
    outputs = {}
    for label, image in drivers.items():
        source = node("LoadImage", image=image)
        pose = node("SAM3DBody_Predict", sam3d_body_model=loader, image=source,
                    run_hand_refinement=True, fov=0.0, batch_size=1)
        fitted = node("SAM3DBodyMod_ApplyShape", sam3d_body_model=loader,
                      mhr_pose_data=pose, shape_profile=profile, shape_strength=1.0,
                      proportion_strength=1.0, person_index=0, anchor="pelvis", batch_size=1)
        glb = node("BuildPoseFile", pose_data=fitted, sam3d_body_model=loader,
                   format="glb", **{"format.mesh_style":"body_mesh",
                   "format.mesh_style.bone_vis":"off", "format.mesh_style.shader":"default",
                   "format.bone_smooth_window":0}, fps=24.0, camera_translation="off", track_index=0)
        output = node("SaveGLB", mesh=glb, filename_prefix=f"{prefix}/{label}")
        outputs[label] = output[0]
    return graph, outputs


def upload(url, path, run_id, index):
    # Generated names avoid exposing local filenames or overwriting another run.
    suffix = path.suffix.lower()
    name = f"{index:02d}{suffix}"
    boundary = uuid.uuid4().hex
    data = bytearray()
    def field(key, value):
        data.extend(f"--{boundary}\r\nContent-Disposition: form-data; name=\"{key}\"\r\n\r\n{value}\r\n".encode())
    field("type", "input")
    field("subfolder", f"character_pilot/{run_id}")
    field("overwrite", "false")
    data.extend(f"--{boundary}\r\nContent-Disposition: form-data; name=\"image\"; filename=\"{name}\"\r\nContent-Type: application/octet-stream\r\n\r\n".encode())
    data.extend(path.read_bytes())
    data.extend(f"\r\n--{boundary}--\r\n".encode())
    result = request(url, "/upload/image", bytes(data), {"Content-Type":f"multipart/form-data; boundary={boundary}"})
    return "/".join(filter(None, (result.get("subfolder"), result["name"])))


def glb_info(data):
    if len(data) < 20:
        raise ValueError("Truncated GLB")
    magic, version, length, chunk_length, chunk_type = struct.unpack_from("<4s4I", data)
    if magic != b"glTF" or version != 2 or length != len(data) or chunk_type != 0x4E4F534A or chunk_length > len(data)-20:
        raise ValueError("Not a valid GLB v2 container")
    doc = json.loads(data[20:20+chunk_length])
    skins = doc.get("skins", [])
    if len(skins) != 1 or len(skins[0].get("joints", [])) != 127:
        raise ValueError("Expected one 127-joint MHR skin")
    if not any("skin" in n and "mesh" in n for n in doc.get("nodes", [])):
        raise ValueError("Expected skinned body mesh")
    if not doc.get("animations"):
        raise ValueError("Expected posed animation channels")
    return {"joint_count":127, "animations":len(doc["animations"]), "sha256":hashlib.sha256(data).hexdigest()}


def find_glb(output):
    # V3 Saved3DModels currently reports under '3d'; avoid depending on a key.
    files = []
    for values in output.values():
        if isinstance(values, list):
            files.extend(x for x in values if isinstance(x, dict) and
                         x.get("type") == "output" and str(x.get("filename","")).lower().endswith(".glb"))
    if len(files) != 1:
        raise RuntimeError(f"Expected exactly one GLB output, received: {output}")
    return files[0]


def retrieve(url, out, state, timeout):
    pid = state["prompt_id"]
    if not pid:
        raise RuntimeError("Submission ID was not recorded. Inspect the original ComfyUI queue/history before retrying.")
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        h = request(url, "/history/" + urllib.parse.quote(pid, safe=""))
        if pid in h:
            history = h[pid]
            write_json(out / "history.json", history)
            status = history.get("status", {})
            if status.get("status_str") == "error":
                raise RuntimeError("ComfyUI execution failed; inspect history.json")
            if all(node in history.get("outputs", {}) for node in state["outputs"].values()):
                results = {}
                for name, node in state["outputs"].items():
                    f = find_glb(history["outputs"][node])
                    data = request(url, "/view?" + urllib.parse.urlencode({k:f[k] for k in ("filename","subfolder","type")}), raw=True)
                    results[name] = glb_info(data)
                    dest = out / (name + ".glb")
                    tmp = dest.with_suffix(".glb.tmp")
                    tmp.write_bytes(data)
                    tmp.replace(dest)
                write_json(out / "artifacts.json", results)
                print(f"Retrieved {len(results)} rigged GLBs in {out}")
                return
            if status.get("completed"):
                raise RuntimeError("Job completed without all expected GLBs; inspect history.json")
        print(f"Waiting for {pid}", flush=True)
        time.sleep(4)
    raise TimeoutError(f"Job not retrieved; use resume {out} against the original pod/tunnel")


def check_inputs(paths):
    from PIL import Image
    sizes = []
    for path in paths:
        if not path.is_file() or path.suffix.lower() not in (".png", ".jpg", ".jpeg", ".webp"):
            raise ValueError(f"Expected local PNG/JPEG/WebP: {path}")
        with Image.open(path) as im:
            if im.getexif().get(274, 1) != 1:
                raise ValueError(f"Normalize EXIF orientation before uploading {path}")
            sizes.append(im.size)
    return sizes


def external_output(path):
    repo = Path(__file__).resolve().parents[1]
    out = path.expanduser().resolve()
    if out == repo or repo in out.parents:
        raise ValueError("Keep private character assets outside the Git checkout")
    return out


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--url", default=os.environ.get("FRAME_STUDIO_COMFY_URL", DEFAULT_URL))
    sub = parser.add_subparsers(dest="command", required=True)
    check = sub.add_parser("check")
    check.add_argument("--model", default=MODEL)
    run = sub.add_parser("run")
    run.add_argument("--ref", nargs="+", type=Path, required=True, help="3–5 same-size full-body images")
    run.add_argument("--standing", type=Path, required=True)
    run.add_argument("--prone", type=Path, required=True)
    run.add_argument("--poseography", type=Path, help="Optional clean full-body PNG; image-based recovery")
    run.add_argument("--height-m", type=float, required=True)
    run.add_argument("--out", type=Path, required=True, help="New local output directory, outside Git")
    run.add_argument("--model", default=MODEL)
    run.add_argument("--fit-iterations", type=int, default=0, choices=range(0,201))
    run.add_argument("--timeout", type=int, default=900)
    run.add_argument("--submit", action="store_true", help="Explicitly permit image upload and GPU submission")
    resume = sub.add_parser("resume")
    resume.add_argument("out", type=Path)
    resume.add_argument("--timeout", type=int, default=900)
    args = parser.parse_args()
    if args.command == "check":
        preflight(args.url,args.model)
        print("Required nodes and model are available.")
        return
    out = external_output(args.out)
    if args.command == "resume":
        state = json.loads((out/"submission.json").read_text())
        if args.url.rstrip("/") != state["url"]:
            raise ValueError("Use the original ComfyUI URL and original pod tunnel")
        retrieve(args.url,out,state,args.timeout)
        return
    if not 0.8 <= args.height_m <= 2.5:
        raise ValueError("Height must be in metres")
    if not 3 <= len(args.ref) <= 5:
        raise ValueError("Use 3–5 reference images")
    drivers = {"standing":args.standing, "prone":args.prone}
    if args.poseography:
        drivers["poseography"] = args.poseography
    sizes = check_inputs(args.ref)
    if len(set(sizes)) != 1:
        raise ValueError("Reference images must have the same dimensions; prepare consistent full-body framing without stretching")
    check_inputs(drivers.values())
    preflight(args.url,args.model)
    if not args.submit:
        print("Inputs and pod preflight passed. Add --submit to upload and run.")
        return
    out.mkdir(parents=True, exist_ok=False)
    run_id = uuid.uuid4().hex
    paths = list(dict.fromkeys(p.resolve() for p in [*args.ref,*drivers.values()]))
    write_json(out/"manifest.json", {"height_m":args.height_m, "model":args.model,
               "run_id":run_id, "refs":[str(p.resolve()) for p in args.ref],
               "drivers":{k:str(v.resolve()) for k,v in drivers.items()},
               "input_sha256":{str(p):hashlib.sha256(p.read_bytes()).hexdigest() for p in paths},
               "fit_iterations":args.fit_iterations,
               "poseography_method":"image-based recovery" if args.poseography else None})
    names = {p:upload(args.url,p,run_id,i) for i,p in enumerate(paths)}
    graph, outputs = make_graph(args.model,[names[p.resolve()] for p in args.ref],
                {k:names[v.resolve()] for k,v in drivers.items()}, f"character_pilot/{run_id}",args.fit_iterations)
    write_json(out/"prompt_api.json",graph)
    # Persist intent before POST. Never auto-resubmit if response is lost.
    state = {"url":args.url.rstrip("/"), "outputs":outputs, "run_id":run_id, "prompt_id":None}
    write_json(out/"submission.json",state)
    reply = request(args.url,"/prompt",json.dumps({"prompt":graph,"client_id":run_id}).encode(),
                    {"Content-Type":"application/json"})
    state["prompt_id"] = reply["prompt_id"]
    write_json(out/"submission.json",state)
    print("Queued:",state["prompt_id"],flush=True)
    retrieve(args.url,out,state,args.timeout)

if __name__ == "__main__":
    main()
