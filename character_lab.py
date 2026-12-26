"""Local, versioned character pose corrections; original GLBs remain immutable."""
import hashlib
import json
import math
import os
import re
import tempfile
import uuid
from datetime import datetime, timezone
from pathlib import Path

import character_viewer as C

REVISION_ID = re.compile(r"[0-9a-f]{32}")
SCHEMA = 1
RIG_ROLES = {"hip", "chest", "neck", "head"} | {s+"_"+p for s in ("left","right") for p in ("shoulder","elbow","hand","thigh","knee","foot")}
PIN_ROLES = {s+"_"+p for s in ("left","right") for p in ("hand","foot")}

def validate_preset(p):
    if not isinstance(p, dict) or not isinstance(p.get("name"), str) or not 1 <= len(p["name"].strip()) <= 100:
        raise ValueError("Invalid pose name")
    bones = p.get("bones")
    if not isinstance(bones, dict) or not bones or any(k not in RIG_ROLES for k in bones):
        raise ValueError("Invalid pose bones")
    result = {}
    for k, v in bones.items():
        if not isinstance(v, dict) or not isinstance(v.get("name"), str) or len(v["name"]) > 200 or not isinstance(v.get("q"), list) or len(v["q"]) != 4:
            raise ValueError("Invalid pose bone")
        q = [num(x, -1.000001, 1.000001) for x in v["q"]]
        if not .999 <= sum(x*x for x in q) <= 1.001:
            raise ValueError("Invalid pose quaternion")
        result[k] = {"name": v["name"], "q": q}
    out = {"name": p["name"].strip(), "bones": result, "orientation": vector(p.get("orientation",[0,0,0]), -180, 180)}
    if p.get("frame") is not None:
        q = p["frame"]
        if not isinstance(q, list) or len(q) != 4:
            raise ValueError("Invalid pose frame")
        q = [num(x, -1.000001, 1.000001) for x in q]
        if not .999 <= sum(x*x for x in q) <= 1.001:
            raise ValueError("Invalid pose frame")
        out["frame"] = q
    return out

def preset_dir(root):
    d = root.resolve() / "pose-library"
    if d.is_symlink() or (d.exists() and not d.is_dir()):
        raise ValueError("Invalid pose library directory")
    return d

def list_presets(root):
    rows = []
    for path in preset_dir(root).glob("pose-*.json"):
        p = read_json(path)
        if not p:
            continue
        try:
            v = validate_preset(p)
            rows.append({**v, "id": path.stem[5:]})
        except ValueError:
            continue
    return sorted(rows, key=lambda row: row["name"].lower())

DEFAULT_TABLE = {"length_m": 2.10, "width_m": .85, "height_m": .78,
                 "thickness_m": .215, "head_section_m": .36,
                 "aperture_length_m": .21, "aperture_width_m": .142}


def num(value, low, high):
    if type(value) not in (int, float) or not math.isfinite(value) or not low <= value <= high:
        raise ValueError(f"Expected finite number in [{low}, {high}]")
    return float(value)


def vector(value, low, high):
    if not isinstance(value, list) or len(value) != 3:
        raise ValueError("Expected XYZ vector")
    return [num(x, low, high) for x in value]


def table_dimensions(project):
    """Use imported room metadata, not a mesh guess. Fall back if absent."""
    try:
        t = json.loads((Path(project) / "scene/room.json").read_text())["table"]
        result = {"length_m": num(t["main_length_m"], 1, 4),
                  "width_m": num(t["width_m"], .35, 2),
                  "height_m": num(t["top_z_m"], .2, 1.5),
                  "thickness_m": num(t["pad_thickness_m"], .03, .6),
                  "head_section_m": num(t["integrated_head_section_m"], .15, .8),
                  "aperture_length_m": num(t["face_aperture_m"][0], .05, .5),
                  "aperture_width_m": num(t["face_aperture_m"][1], .05, .5)}
        if result["aperture_width_m"] >= result["width_m"] or result["aperture_length_m"] >= result["head_section_m"] or result["head_section_m"] >= result["length_m"]:
            raise ValueError("Invalid table aperture")
        return {**result, "source": "Imported room.json"}
    except (OSError, KeyError, TypeError, IndexError, ValueError):
        return {**DEFAULT_TABLE, "source": "V2.4 defaults; verify against scene"}


def context(root, trial, pose):
    if not isinstance(trial, str) or not C.TRIAL_NAME.fullmatch(trial):
        raise ValueError("Invalid trial")
    if pose not in C.POSES:
        raise ValueError("Invalid pose")
    entry, assets = C.trial_catalog(root, trial)
    glb = assets.get("mesh-" + pose)
    if glb is None:
        raise ValueError("Pose not found")
    directory = root.resolve() / trial / "character_lab"
    if directory.is_symlink() or (directory.exists() and not directory.is_dir()):
        raise ValueError("Invalid character lab directory")
    return entry, glb, directory, assets.get("mesh-canonical" if C.canonical_family(pose) else "mesh-standing")


def checksum(path):
    if path is None:
        return None
    h = hashlib.sha256()
    with path.open("rb") as f:
        for data in iter(lambda: f.read(1024 * 1024), b""):
            h.update(data)
    return h.hexdigest()


def read_json(path):
    if path.is_symlink() or not path.is_file() or path.stat().st_size > 256 * 1024:
        return None
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else None
    except (OSError, ValueError):
        return None


def atomic(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.parent.is_symlink() or path.is_symlink():
        raise ValueError("Unsafe revision path")
    with tempfile.NamedTemporaryFile("w", encoding="utf-8", dir=path.parent, delete=False) as f:
        tmp = Path(f.name)
        try:
            json.dump(data, f, indent=2, allow_nan=False)
            f.write("\n")
            f.flush()
            os.fsync(f.fileno())
        except Exception:
            tmp.unlink(missing_ok=True)
            raise
    try:
        os.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)


def validate_state(s):
    if not isinstance(s, dict) or s.get("pose_base") not in ("source", "default"):
        raise ValueError("Invalid pose base")
    j = s.get("joints")
    if not isinstance(j, dict) or len(j) > 512:
        raise ValueError("Invalid joint corrections")
    joints = {}
    for k, v in j.items():
        if not isinstance(k, str) or not re.fullmatch(r"0|[1-9][0-9]{0,3}", k):
            raise ValueError("Invalid joint index")
        joints[k] = vector(v, -180, 180)
    support = s.get("support")
    if not isinstance(support, dict) or support.get("mode") not in ("none", "floor", "table", "bed", "chair", "wall"):
        raise ValueError("Invalid support")
    for key in ("metric", "xray"):
        if type(s.get(key) if key == "metric" else support.get(key)) is not bool:
            raise ValueError("Invalid display flag")
    result = {"pose_base": s["pose_base"],
            "rotation_deg": vector(s.get("rotation_deg"), -180, 180),
            "translation_m": vector(s.get("translation_m"), -5, 5),
            "metric": s["metric"], "joints": joints,
            "support": {"mode": support["mode"], "height_m": num(support.get("height_m"), .1, 2),
                        "xray": support["xray"]}}
    if "wall_z_m" in support:
        result["support"]["wall_z_m"] = num(support["wall_z_m"], -2, 2)
    if "stance" in s:
        st = s["stance"]
        allowed_roles = PIN_ROLES | {"hip", "chest", "head", "left_elbow", "right_elbow", "left_knee", "right_knee"}
        surfaces = {"none": set(), "floor": {"floor"}, "wall": {"floor", "wall"},
                    "table": {"floor", "pad"}, "bed": {"floor", "pad"}, "chair": {"floor", "pad"}}[support["mode"]]
        if not isinstance(st, dict) or type(st.get("assist")) is not bool:
            raise ValueError("Invalid stance")
        contacts, targets = st.get("contacts"), st.get("targets")
        if not isinstance(contacts, dict) or any(k not in allowed_roles or not isinstance(v, str) or v not in surfaces for k,v in contacts.items()):
            raise ValueError("Invalid stance contacts")
        if not isinstance(targets, dict) or any(k not in contacts for k in targets):
            raise ValueError("Invalid stance anchors")
        checked = {}
        for k,v in targets.items():
            if not isinstance(v, dict) or v.get("surface") != contacts[k] or not isinstance(v.get("uv"), list) or len(v["uv"]) != 2:
                raise ValueError("Invalid surface-relative anchor")
            checked[k] = {"surface": v["surface"], "uv": [num(x, -10, 10) for x in v["uv"]]}
        result["stance"] = {"contacts": contacts, "targets": checked, "assist": st["assist"],
                            "friction": num(st.get("friction"), 0, 1.2), "depth_m": num(st.get("depth_m"), -.15, .15)}
        if "engagement" in st:
            e = st["engagement"]
            if not isinstance(e, dict) or set(e) != {"neck", "core", "arms", "legs"}:
                raise ValueError("Invalid regional posture engagement")
            result["stance"]["engagement"] = {k: num(v, 0, 1) for k,v in e.items()}
    if "rig" in s:
        rig = s["rig"]
        if not isinstance(rig, dict) or len(rig) > 16 or any(k not in RIG_ROLES or type(v) is not int or not 0 <= v <= 4095 for k, v in rig.items()) or len(set(rig.values())) != len(rig):
            raise ValueError("Invalid semantic rig mapping")
        result["rig"] = rig
    if "pins" in s:
        pins = s["pins"]
        if not isinstance(pins, dict) or any(k not in PIN_ROLES for k in pins):
            raise ValueError("Invalid pins")
        result["pins"] = {k: vector(v, -10, 10) for k, v in pins.items()}
    return result


def get(root, trial, pose, project=None):
    entry, glb, directory, standing = context(root, trial, pose)
    source = checksum(glb)
    stand_sha = source if pose in {"standing", "canonical"} else checksum(standing)
    calibration = read_json(directory / ("canonical-calibration.json" if C.canonical_family(pose) else "calibration.json"))
    if calibration and (calibration.get("standing_sha256") != stand_sha or calibration.get("target_height_m") != entry["height_m"]):
        calibration = None
    if calibration:
        try:
            num(calibration["raw_height_m"], .4, 3.5)
            calibration["state"] = validate_state(calibration["state"])
        except (ValueError, KeyError):
            calibration = None
    revisions = []
    if directory.is_dir():
        for p in directory.glob("revision-*.json"):
            data = read_json(p)
            if not data or data.get("pose") != pose or data.get("schema") != SCHEMA:
                continue
            if not isinstance(data.get("id"), str) or not REVISION_ID.fullmatch(data["id"]) or p.name != "revision-" + data["id"] + ".json":
                continue
            try:
                data["state"] = validate_state(data["state"])
                data["stale"] = data["source_sha256"] != source
                revisions.append(data)
            except (ValueError, KeyError, TypeError):
                continue
    revisions.sort(key=lambda r: str(r.get("created", "")), reverse=True)
    return {"source_sha256": source, "standing_sha256": stand_sha,
            "calibration": calibration, "revisions": revisions,
            "table": table_dimensions(project), "presets": list_presets(root)}


def transfer_pose(root, entry, assets, b):
    from character_pilot.pose_transfer import transfer
    driver_pose = b.get("driver_pose")
    if driver_pose not in C.DRIVER_POSES:
        raise ValueError("Select a native MHR pose driver")
    canonical = entry.get("canonical")
    target_path = assets.get("mesh-canonical")
    driver_path = assets.get("mesh-" + driver_pose)
    if not canonical or not target_path or not driver_path:
        raise ValueError("Adopt a canonical standing body and obtain a pose reconstruction first")
    target, driver = target_path.read_bytes(), driver_path.read_bytes()
    target_sha = hashlib.sha256(target).hexdigest()
    driver_sha = hashlib.sha256(driver).hexdigest()
    if target_sha != canonical["sha256"] or target_sha != b.get("canonical_sha256"):
        raise ValueError("Canonical body changed; refresh Character Lab")
    result, report = transfer(target, driver)
    sha = hashlib.sha256(result).hexdigest()
    directory = root.resolve() / entry["id"] / "pose_transfers"
    pointer = directory / (driver_pose + ".json")
    if directory.is_symlink() or pointer.is_symlink():
        raise ValueError("Unsafe pose transfer path")
    directory.mkdir(exist_ok=True)
    dest = directory / (sha + ".glb")
    if dest.is_symlink():
        raise ValueError("Unsafe transferred asset")
    if dest.exists():
        if checksum(dest) != sha:
            raise ValueError("Transferred asset checksum changed")
    else:
        with tempfile.NamedTemporaryFile(dir=directory, delete=False) as f:
            tmp = Path(f.name)
            try:
                f.write(result); f.flush(); os.fsync(f.fileno())
                os.replace(tmp, dest)
            finally:
                tmp.unlink(missing_ok=True)
    record = {"schema": 1, "sha256": sha, "canonical_sha256": target_sha,
              "driver_sha256": driver_sha, "driver_pose": driver_pose,
              "created": datetime.now(timezone.utc).isoformat(), "diagnostics": report}
    atomic(pointer, record)
    return {"transfer": record, "pose": "canonical-" + driver_pose}


def save(root, b):
    trial, pose = b["trial"], b["pose"]
    entry, glb, directory, _ = context(root, trial, pose)
    source = checksum(glb)
    if source != b.get("source_sha256"):
        raise ValueError("Source GLB has changed; reload the trial before saving")
    action = b["action"]
    if action == "transfer_pose":
        entry, assets = C.trial_catalog(root, trial)
        return transfer_pose(root, entry, assets, b)
    state = validate_state(b["state"])
    now = datetime.now(timezone.utc).isoformat()
    if action == "preset":
        p = validate_preset(b["preset"])
        p["id"] = uuid.uuid4().hex
        atomic(preset_dir(root) / ("pose-" + p["id"] + ".json"), p)
        return {"preset": p}
    if action == "revision":
        label = b.get("name", "")
        if not isinstance(label, str):
            raise ValueError("Invalid revision name")
        label = label.strip()
        if not 1 <= len(label) <= 100:
            raise ValueError("Enter a revision name (1–100 characters)")
        basis = b.get("scale_basis_m")
        if basis is not None:
            basis = num(basis, .4, 3.5)
        revision = {"schema": SCHEMA, "id": uuid.uuid4().hex, "name": label,
                    "created": now, "trial": trial, "pose": pose, "source_sha256": source,
                    "target_height_m": entry["height_m"], "scale_basis_m": basis,
                    "state": state, "axes": "glTF Y-up; pitch X, yaw Y, roll Z; global Euler YXZ; joint local XYZ"}
        atomic(directory / ("revision-" + revision["id"] + ".json"), revision)
        return {"revision": revision}
    if action == "calibration":
        if pose not in {"standing", "canonical"} or b.get("confirmed") is not True:
            raise ValueError("Confirm an upright standing pose before recalibrating")
        dims = vector(b["raw_extents_m"], .001, 5)
        height = num(dims[1], .4, 3.5)
        if height <= max(dims[0], dims[2]):
            raise ValueError("Standing pose is not upright")
        data = {"schema": SCHEMA, "created": now, "standing_sha256": source,
                "target_height_m": entry["height_m"], "raw_height_m": height,
                "raw_extents_m": dims, "scale_factor": entry["height_m"] / height, "state": state}
        atomic(directory / ("canonical-calibration.json" if C.canonical_family(pose) else "calibration.json"), data)
        return {"calibration": data}
    if action == "reset_calibration":
        if pose not in {"standing", "canonical"}:
            raise ValueError("Reset calibration from standing")
        (directory / ("canonical-calibration.json" if C.canonical_family(pose) else "calibration.json")).unlink(missing_ok=True)
        return {"calibration": None}
    raise ValueError("Unknown Character Lab action")
