"""Opt-in, local SAM3D Body controlled extraction comparisons."""
import hashlib
import math
import os
import tempfile
import json
import re
import threading
import time
import uuid
from pathlib import Path
from urllib.parse import urlencode, quote

import character_viewer as C
from character_pilot import pilot

VIEWS = ("front", "left", "rear", "three_quarter")
FOVS = (0, 15, 20, 25, 30, 40)
ACTIVE = {"preparing", "submitted", "retrieving", "solving"}


def candidates(batch, driver="front", fov=0):
    def row(view, angle, mode="raw", iterations=0):
        return dict(id=f"{view}-{angle}-{mode}", view=view, fov=angle,
                    mode=mode, fit_iterations=iterations, status="pending")
    if batch == "neutral":
        return [dict(id=id,view=view,fov=0,mode=mode,fit_iterations=0,status="pending")
                for id,view,mode in (("front-source","front","source"),("left-source","left","source"),
                                     ("neutral-corrected","front","corrected"),("neutral-calibrated","front","calibrated"))]
    if batch == "views":
        return [row(v, 0) for v in VIEWS]
    if batch == "fov":
        return [row(v, f) for v in ("front", "left") for f in FOVS]
    if batch == "shape" and driver in VIEWS and fov in FOVS:
        return [row(driver, fov), row(driver, fov, "shape"),
                row(driver, fov, "shape-proportions"),
                row(driver, fov, "silhouette", 24)]
    raise ValueError("Invalid batch, driver or FoV")


def make_graph(rows, names, prefix):
    if any(r["mode"] in {"source","corrected","calibrated"} for r in rows):
        raise ValueError("Neutral reconstruction is local, not a ComfyUI graph")
    graph, outputs, predictions, profiles = {}, {}, {}, {}
    def node(kind, **inputs):
        key = str(len(graph)+1)
        graph[key] = dict(class_type=kind, inputs=inputs)
        return [key, 0]
    loader = node("SAM3DBody_Loader", model_file=pilot.MODEL)
    sources = {v: node("LoadImage", image=names[v]) for v in VIEWS}
    batch = None
    for row in rows:
        v, fov, mode, it = (row[k] for k in ("view","fov","mode","fit_iterations"))
        if (v,fov) not in predictions:
            predictions[v,fov] = node("SAM3DBody_Predict", sam3d_body_model=loader,
                                      image=sources[v], run_hand_refinement=True,
                                      fov=float(fov), batch_size=1)
        pose = predictions[v,fov]
        if mode != "raw":
            if batch is None:
                batch = sources[VIEWS[0]]
                for view in VIEWS[1:]:
                    batch = node("ImageBatch", image1=batch, image2=sources[view])
            if it not in profiles:
                profiles[it] = node("SAM3DBodyMod_DetectShape", sam3d_body_model=loader, image=batch,
                    preset="real_human", person_index=0, fit_strength=1.0,
                    fit_iterations=it, recognition_exaggeration=1.0, fov=0.0,
                    batch_size=1, mask_polarity="auto", auto_mask_threshold=0.08)
            pose = node("SAM3DBodyMod_ApplyShape", sam3d_body_model=loader,
                         mhr_pose_data=pose, shape_profile=profiles[it],
                         shape_strength=1.0, proportion_strength=0.0 if mode=="shape" else 1.0,
                         person_index=0, anchor="pelvis", batch_size=1)
        glb = node("BuildPoseFile", pose_data=pose, sam3d_body_model=loader,
                   format="glb", **{"format.mesh_style":"body_mesh",
                   "format.mesh_style.bone_vis":"off", "format.mesh_style.shader":"default",
                   "format.bone_smooth_window":0}, fps=24.0, camera_translation="off", track_index=0)
        outputs[row["id"]] = node("SaveGLB", mesh=glb, filename_prefix=f"{prefix}/{row['id']}")[0]
    return graph, outputs


class Debug:
    def __init__(self, root, url, target=None):
        self.root = pilot.external_output(Path(root))
        self.directory = self.root / "_extraction-debug"
        if self.directory.is_symlink():
            raise ValueError("Extraction debug directory must not be a symlink")
        self.directory.mkdir(parents=True, exist_ok=True)
        self.url = url.rstrip("/")
        self.target = target
        self.lock = threading.RLock()
        self.active = None
        for run in self.runs():
            if run["status"] in ACTIVE:
                run.update(status="interrupted", error=("Local solve interrupted; start a new local batch." if run.get("batch")=="neutral" else "Local service restarted. Retrieve against the original pod; never resubmit automatically."))
                self.save(run)

    def path(self, id):
        if not isinstance(id,str) or not re.fullmatch(r"[a-f0-9]{32}",id):
            raise ValueError("Invalid debug run ID")
        path = self.directory / id
        if path.is_symlink() or not path.resolve().is_relative_to(self.directory.resolve()):
            raise ValueError("Invalid debug run path")
        return path

    def read(self, id):
        p = C.contained_file(self.directory.resolve(),self.path(id)/"manifest.json",{".json"})
        if not p:
            raise ValueError("Debug run not found")
        return json.loads(p.read_text())

    def runs(self):
        result = []
        for p in self.directory.iterdir():
            if re.fullmatch(r"[a-f0-9]{32}",p.name) and not p.is_symlink():
                try: result.append(self.read(p.name))
                except (ValueError,OSError): pass
        return sorted(result,key=lambda r:r["created"],reverse=True)

    def save(self, run):
        pilot.write_json(self.path(run["id"])/"manifest.json",run)

    @staticmethod
    def neutral_source(run, view):
        if run.get("batch")!="shape":
            return None
        return next((r for r in run.get("candidates",[]) if r.get("view")==view
                     and r.get("fov")==0 and r.get("mode")=="shape-proportions"
                     and r.get("status")=="completed" and r.get("artifact",{}).get("sha256")), None)

    @staticmethod
    def reference_key(run):
        try:
            hashes=tuple(run["inputs"][v]["sha256"] for v in VIEWS)
            if not all(re.fullmatch(r"[a-f0-9]{64}",h) for h in hashes):return None
            return (run["trial"],run["model"],*hashes)
        except (KeyError,TypeError):return None

    def neutral_pairs(self, runs):
        # Offer the most recent compatible pair per reference snapshot/model.
        # No probing of the pod and no new extractions.
        fronts={};sides={}
        for run in runs:
            key=self.reference_key(run)
            if key is None:continue
            if self.neutral_source(run,"front"):fronts.setdefault(key,run)
            if self.neutral_source(run,"left"):sides.setdefault(key,run)
        return [dict(trial=front["trial"],front=front["id"],left=sides[key]["id"],
                     front_created=front["created"],left_created=sides[key]["created"])
                for key,front in fronts.items() if key in sides]

    def catalog(self):
        with self.lock:
            runs=self.runs()
            return {**C.catalog(self.root),"runs":runs,"neutral_pairs":self.neutral_pairs(runs),"active":self.active,
                    "target":self.target,"url":self.url}

    def asset(self,id,name):
        try:
            run=self.read(id)
            files={r["id"]+".glb" for r in run["candidates"] if r["status"]=="completed"}
            files.update(r["file"] for r in run["inputs"].values())
            if name in files:
                return C.contained_file(self.path(id).resolve(),self.path(id)/name,{".glb",*C.IMAGE_TYPES})
        except (ValueError,OSError,KeyError): pass
        return None

    def adopt(self, data):
        """Promote only the verified, unscaled neutral reconstruction."""
        from character_lab import atomic
        from character_pilot.neutral_reconstruction import Model
        trial, _ = C.trial_catalog(self.root, data["trial"])
        run = self.read(data["id"])
        if (data.get("confirmed") is not True or run.get("trial") != trial["id"]
                or run.get("batch") != "neutral" or run.get("status") != "completed"):
            raise ValueError("Confirm a completed local neutral reconstruction for this trial")
        candidate = next((c for c in run["candidates"] if c["id"] == "neutral-corrected"
                          and c["status"] == "completed"), None)
        path = self.asset(run["id"], "neutral-corrected.glb")
        if not candidate or not path:
            raise ValueError("Unscaled reconstruction missing")
        content = path.read_bytes()
        sha = hashlib.sha256(content).hexdigest()
        if sha != candidate["artifact"]["sha256"]:
            raise ValueError("Reconstruction checksum changed")
        metrics = Model(content).metrics()
        height = metrics["height_m"]
        if not math.isfinite(height) or not .4 <= height <= 3.5 or not math.isclose(
                height, run["diagnostics"]["corrected"]["height_m"], abs_tol=1e-5):
            raise ValueError("Reconstruction height does not match diagnostics")
        folder = self.root / trial["id"] / "canonical"
        pointer = folder.parent / "canonical.json"
        if folder.is_symlink() or pointer.is_symlink():
            raise ValueError("Unsafe canonical path")
        folder.mkdir(exist_ok=True)
        dest = folder / (sha + ".glb")
        if dest.is_symlink():
            raise ValueError("Unsafe canonical asset")
        if dest.exists():
            if hashlib.sha256(dest.read_bytes()).hexdigest() != sha:
                raise ValueError("Existing canonical asset checksum changed")
        else:
            with tempfile.NamedTemporaryFile(dir=folder, delete=False) as f:
                tmp = Path(f.name)
                try:
                    f.write(content); f.flush(); os.fsync(f.fileno())
                    os.replace(tmp, dest)
                finally:
                    tmp.unlink(missing_ok=True)
        record = dict(schema=1, sha256=sha, run_id=run["id"], raw_height_m=height,
                      target_height_m=trial["height_m"], created=time.time(),
                      model=run["model"], sources=run.get("sources", {}))
        if trial.get("canonical", {}) and trial["canonical"]["sha256"] == sha and trial["canonical"]["run_id"] == run["id"]:
            return {"canonical": trial["canonical"]}
        atomic(pointer, record)
        return {"canonical": record}

    def action(self, data):
        with self.lock:
            if self.active:
                raise ValueError("An extraction debug batch is already running")
            if data.get("action")=="adopt":
                return self.adopt(data)
            if data.get("action")=="resume":
                run=self.read(data["id"])
                if run["status"] not in {"interrupted","failed","partial"} or not run.get("prompt_id"):
                    raise ValueError("No confirmed submission to retrieve")
                if run["url"]!=self.url or run["target"]!=self.target:
                    raise ValueError("Reconnect the original pinned pod and URL before retrieving")
                if not self.target:
                    raise ValueError("Retrieval after restart requires a pinned VCP target")
                run.update(status="retrieving",error=None)
                resume=True
            elif data.get("action")=="start" and data.get("batch")=="neutral":
                trial,_=C.trial_catalog(self.root,data["trial"])
                front,left=self.read(data["front_run"]),self.read(data["left_run"])
                key=self.reference_key(front)
                if key is None or key!=self.reference_key(left) or front["trial"]!=trial["id"]:
                    raise ValueError("Front and side must be Batch C results for the same trial, model and reference snapshots")
                sources={}
                for view,source in (("front",front),("left",left)):
                    row=self.neutral_source(source,view)
                    if not row or not self.asset(source["id"],row["id"]+".glb"):
                        raise ValueError("Run Batch C with Auto FoV and Shape + proportions for both front and left first")
                    sources[view]=dict(run=source["id"],candidate=row["id"],sha256=row["artifact"]["sha256"])
                # Copy reference snapshots only after validating each path and digest.
                snapshots={}
                for v in VIEWS:
                    ref=front["inputs"][v]; p=self.asset(front["id"],ref["file"])
                    if not p:raise ValueError("Original reference snapshot missing")
                    content=p.read_bytes()
                    if hashlib.sha256(content).hexdigest()!=ref["sha256"]:
                        raise ValueError("Original reference snapshot changed")
                    snapshots[v]=(ref,content)
                id=uuid.uuid4().hex
                out=self.path(id);out.mkdir();inputs={}
                for v,(ref,content) in snapshots.items():
                    name=v+Path(ref["file"]).suffix.lower()
                    (out/name).write_bytes(content);inputs[v]=dict(file=name,name=ref["name"],sha256=ref["sha256"])
                run=dict(id=id,trial=trial["id"],height_m=trial["height_m"],created=time.time(),
                         batch="neutral",model=front["model"],inputs=inputs,candidates=candidates("neutral"),
                         sources=sources,url=None,target=None,status="solving",prompt_id=None,error=None)
                resume=False
            elif data.get("action")=="start":
                rows=candidates(data["batch"],data.get("driver","front"),data.get("fov",0))
                trial, assets=C.trial_catalog(self.root,data["trial"])
                refs=data["refs"]
                allowed={r["id"]:r for r in trial["references"]}
                if set(refs)!=set(VIEWS) or len(set(refs.values()))!=4 or not all(k in allowed for k in refs.values()):
                    raise ValueError("Select four distinct trial reference images")
                id=uuid.uuid4().hex
                paths={v:assets[refs[v]] for v in VIEWS}
                sizes=pilot.check_inputs(paths.values())
                if data["batch"]=="shape" and len(set(sizes))!=1:
                    raise ValueError("Shape fitting requires same-size references; prepare consistent framing without stretching")
                out=self.path(id)
                out.mkdir()
                inputs={}
                for v,p in paths.items():
                    name=v+p.suffix.lower()
                    content=p.read_bytes()
                    (out/name).write_bytes(content)
                    inputs[v]=dict(file=name, name=p.name, sha256=hashlib.sha256(content).hexdigest())
                run=dict(id=id,trial=trial["id"],height_m=trial["height_m"],created=time.time(),
                    batch=data["batch"],model=pilot.MODEL,inputs=inputs,candidates=rows,
                    url=self.url,target=self.target,status="preparing",prompt_id=None,error=None)
                resume=False
            else:
                raise ValueError("Unknown debug action")
            self.save(run)
            self.active=run["id"]
            threading.Thread(target=self.work,args=(run,resume),daemon=True).start()
            return {"id":run["id"]}

    def solve_neutral(self,run):
        from character_pilot.neutral_reconstruction import reconstruct
        out=self.path(run["id"])
        def write(row,content):
            info=pilot.glb_info(content)
            dest=out/(row["id"]+".glb")
            tmp=dest.with_suffix(".glb.tmp");tmp.write_bytes(content);tmp.replace(dest)
            row.update(status="completed",artifact=info,error=None);self.save(run)
        content={}
        for view,row in zip(("front","left"),run["candidates"][:2]):
            source=run["sources"][view]
            p=self.asset(source["run"],source["candidate"]+".glb")
            if not p:raise ValueError("Source GLB disappeared")
            raw=p.read_bytes()
            if hashlib.sha256(raw).hexdigest()!=source["sha256"]:
                raise ValueError("Source GLB digest mismatch")
            content[view]=raw
            write(row,raw)
        corrected,calibrated,report=reconstruct(content["front"],content["left"],run["height_m"])
        run["diagnostics"]=report
        write(run["candidates"][2],corrected)
        write(run["candidates"][3],calibrated)
        run.update(status="completed",error=None)

    def work(self, run, resume=False):
        out=self.path(run["id"])
        try:
            if run.get("batch")=="neutral":
                self.solve_neutral(run)
                return
            if not resume:
                pilot.preflight(self.url,pilot.MODEL)
                names={v:pilot.upload(self.url,out/r["file"],run["id"],i)
                       for i,(v,r) in enumerate(run["inputs"].items())}
                graph,outputs=make_graph(run["candidates"],names,f"extraction_debug/{run['id']}")
                pilot.write_json(out/"prompt_api.json",graph)
                run["outputs"]=outputs
                self.save(run)
                reply=pilot.request(self.url,"/prompt",
                    json.dumps({"prompt":graph,"client_id":run["id"]}).encode(),
                    {"Content-Type":"application/json"})
                run.update(prompt_id=reply["prompt_id"],status="submitted")
                self.save(run)
            pid=run["prompt_id"]
            deadline=time.monotonic()+1800
            while time.monotonic()<deadline:
                histories=pilot.request(self.url,"/history/"+quote(pid,safe=""))
                if pid not in histories:
                    time.sleep(4)
                    continue
                history=histories[pid]
                pilot.write_json(out/"history.json",history)
                run["status"]="retrieving"
                self.save(run)
                for row in run["candidates"]:
                    if row["status"]=="completed": continue
                    node=run["outputs"][row["id"]]
                    if node not in history.get("outputs",{}): continue
                    try:
                        f=pilot.find_glb(history["outputs"][node])
                        content=pilot.request(self.url,"/view?"+urlencode({k:f[k] for k in ("filename","subfolder","type")}),raw=True)
                        info=pilot.glb_info(content)
                        dest=out/(row["id"]+".glb")
                        tmp=dest.with_suffix(".glb.tmp")
                        tmp.write_bytes(content);tmp.replace(dest)
                        row.update(status="completed",artifact=info,error=None)
                    except Exception as e:
                        row.update(status="failed",error=str(e))
                    self.save(run)
                status=history.get("status",{})
                if all(r["status"]=="completed" for r in run["candidates"]):
                    run.update(status="completed",error=None)
                    break
                if status.get("completed") or status.get("status_str")=="error":
                    for r in run["candidates"]:
                        if r["status"]=="pending":r.update(status="failed",error="No GLB in ComfyUI history")
                    run.update(status="partial" if any(r["status"]=="completed" for r in run["candidates"]) else "failed",
                               error=f"ComfyUI history status: {status.get('status_str')}; see history.json and individual results")
                    break
                time.sleep(4)
            else:
                raise TimeoutError("Timed out waiting for original ComfyUI prompt. Retrieve later; do not resubmit blindly.")
        except Exception as e:
            run.update(status="failed",error=str(e))
            if run.get("batch")=="neutral":
                for row in run["candidates"]:
                    if row["status"]=="pending":row.update(status="failed",error=str(e))
                if any(r["status"]=="completed" for r in run["candidates"]):run["status"]="partial"
            elif not run.get("prompt_id"):
                run["error"] += " No confirmed prompt ID; check original worker queue before starting another batch."
        finally:
            with self.lock:
                try: self.save(run)
                finally: self.active=None
