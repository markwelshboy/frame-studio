"""Read-only local character trial catalog. No GPU, uploads, or remote services."""
import json
import math
import os
import re
from pathlib import Path
from urllib.parse import quote

TRIAL_NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,127}")
IMAGE_TYPES = {".png", ".jpg", ".jpeg", ".webp"}
DRIVER_POSES = ("prone", "poseography")
TRANSFER_POSES = tuple("canonical-" + p for p in DRIVER_POSES)
POSES = ("canonical", *TRANSFER_POSES, "standing", *DRIVER_POSES)


def canonical_family(pose):
    return pose == "canonical" or pose in TRANSFER_POSES
VENDOR_ROOT = Path(__file__).resolve().parent / "character_pilot/viewer/node_modules/three"


def default_root():
    return Path(os.environ.get("FRAME_STUDIO_CHARACTER_DATA_DIR",
                               "~/frame-studio-data/character-pilot")).expanduser()


def contained_file(root, path, suffixes):
    """Do not serve a symlink or absolute path that escapes the approved root."""
    try:
        path = path.resolve(strict=True)
        if path.is_relative_to(root) and path.is_file() and path.suffix.lower() in suffixes:
            return path
    except (OSError, RuntimeError):
        pass
    return None


def trial_catalog(root, name):
    root = root.resolve()
    if not TRIAL_NAME.fullmatch(name):
        raise ValueError("Invalid trial name")
    trial = root / name
    if trial.is_symlink() or not trial.is_dir():
        raise ValueError("Trial not found")
    manifest_path = contained_file(root, trial / "manifest.json", {".json"})
    if not manifest_path or manifest_path.stat().st_size > 1024 * 1024:
        raise ValueError("Missing or oversized manifest")
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    height = float(manifest["height_m"])
    if not math.isfinite(height) or not 0.8 <= height <= 2.5:
        raise ValueError("Invalid target height")
    assets = {}
    def register(key, path):
        assets[key] = path
        return "/character-assets/" + quote(name, safe="") + "/" + quote(key, safe="")
    references = []
    def ref_image(value, key, role):
        if not isinstance(value, str):
            return None
        p = Path(value).expanduser()
        # Pilot manifests use absolute paths; relative paths are relative to the trial.
        p = contained_file(root, p if p.is_absolute() else trial / p, IMAGE_TYPES)
        if p is None:
            return None
        return {"id": key, "name": p.name, "role": role, "url": register(key, p)}
    refs = manifest.get("refs", [])
    if isinstance(refs, list):
        for i, value in enumerate(refs[:20]):
            ref = ref_image(value, "ref-" + str(i), "Character reference")
            if ref:
                references.append(ref)
    drivers = manifest.get("drivers", {})
    if not isinstance(drivers, dict):
        raise ValueError("Invalid drivers")
    models = []
    canonical = None
    pointer = trial / "canonical.json"
    folder = trial / "canonical"
    try:
        if not pointer.is_symlink() and not folder.is_symlink() and pointer.stat().st_size < 65536:
            record = json.loads(pointer.read_text())
            sha = record["sha256"]
            if record["schema"] == 1 and re.fullmatch(r"[a-f0-9]{64}", sha):
                path = folder / (sha + ".glb")
                if not path.is_symlink() and contained_file(trial, path, {".glb"}):
                    canonical = record
    except (OSError, ValueError, KeyError, TypeError):
        pass
    for pose in POSES:
        if pose == "canonical":
            if canonical is None:
                continue
            glb = folder / (canonical["sha256"] + ".glb")
            key = "mesh-canonical-" + canonical["sha256"]
            driver = ref_image(drivers.get("standing"), "driver-canonical", "Standing reference")
            models.append({"id": pose, "label": "Canonical standing", "url": register(key, glb),
                           "bytes": glb.stat().st_size, "driver": driver})
            assets["mesh-canonical"] = glb
            continue
        if pose in TRANSFER_POSES:
            if canonical is None:
                continue
            source = pose.removeprefix("canonical-")
            transfers = trial / "pose_transfers"
            pointer = transfers / (source + ".json")
            try:
                if transfers.is_symlink() or pointer.is_symlink() or pointer.stat().st_size > 65536:
                    continue
                record = json.loads(pointer.read_text())
                sha = record["sha256"]
                if (record["schema"] != 1 or record["canonical_sha256"] != canonical["sha256"]
                        or record["driver_pose"] != source or not re.fullmatch(r"[a-f0-9]{64}", sha)):
                    continue
                path = transfers / (sha + ".glb")
                glb = contained_file(trial, path, {".glb"})
                if not glb or path.is_symlink():
                    continue
            except (OSError, ValueError, KeyError, TypeError):
                continue
            driver = ref_image(drivers.get(source), "driver-" + pose, source.title() + " driver")
            models.append({"id": pose, "label": "Canonical · " + source.title(), "url": register("mesh-" + pose + "-" + sha, glb),
                           "bytes": glb.stat().st_size, "driver": driver, "transfer": record})
            assets["mesh-" + pose] = glb
            continue
        glb = contained_file(root, trial / (pose + ".glb"), {".glb"})
        if glb is None:
            continue
        driver = ref_image(drivers.get(pose), "driver-" + pose, pose.title() + " driver")
        models.append({"id": pose, "url": register("mesh-" + pose, glb),
                       "bytes": glb.stat().st_size, "driver": driver,
                       "label": "Standing · original" if canonical and pose == "standing" else pose.title()})
    if not models:
        raise ValueError("No GLB models found")
    return {"id": name, "height_m": height, "models": models, "references": references, "canonical": canonical,
            "preferred_pose": "canonical" if canonical else ("standing" if any(m["id"] == "standing" for m in models) else models[0]["id"]),
            "missing_reference_count": max(0, len(refs[:20]) - len(references)) if isinstance(refs, list) else 0}, assets


def catalog(root):
    root = root.resolve()
    trials, skipped = [], []
    if root.is_dir():
        for trial in sorted(root.iterdir(), key=lambda p: p.name.lower()):
            if trial.is_symlink() or not trial.is_dir() or not (trial / "manifest.json").is_file():
                continue
            try:
                entry, _ = trial_catalog(root, trial.name)
                trials.append(entry)
            except (ValueError, TypeError, KeyError, OSError) as e:
                skipped.append({"name": trial.name, "error": str(e)})
    return {"root": str(root), "trials": trials, "skipped": skipped,
            "viewer_installed": (VENDOR_ROOT / "build/three.module.js").is_file()}


def asset(root, name, key):
    try:
        return trial_catalog(root, name)[1].get(key)
    except (ValueError, KeyError, TypeError, OSError):
        return None


def vendor_file(rel):
    # Only static JS modules from the pinned npm dependency, never arbitrary files.
    p = Path(rel)
    if not (rel.startswith("build/") or rel.startswith("examples/jsm/")):
        return None
    return contained_file(VENDOR_ROOT.resolve(), VENDOR_ROOT / p, {".js"})
