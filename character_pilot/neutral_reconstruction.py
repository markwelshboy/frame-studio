"""Experimental two-view MHR standing-pose correction, entirely local.

Preserves the front GLB's skin, mesh, morph targets and bone translations.
Only joint rotations and root placement change; final calibration is a
separate uniform outer transform. Not a metric multi-view photogrammetry fit.
"""
import json
import math
import struct
from pathlib import Path

import numpy as np

# MHR indices and direct chains, verified against the native 127-joint layout.
SPINE = [(1,34),(34,35),(35,36),(36,37),(37,110),(110,113),(113,126)]
PAIRS = [((38,39),(74,75)),((39,40),(75,76)),((40,42),(76,78)),
         ((2,3),(18,19)),((3,4),(19,20))]
REQUIRED = {0:-1,1:0,2:1,3:2,4:3,8:7,18:1,19:18,20:19,24:23,
            34:1,35:34,36:35,37:36,38:37,39:38,40:39,42:41,
            74:37,75:74,76:75,78:77,110:37,113:110,126:113,41:40,77:76}
MAX_SWING = math.radians(45)


def unit(v):
    n = np.linalg.norm(v)
    if not np.isfinite(n) or n < 1e-8:
        raise ValueError("Degenerate MHR limb direction")
    return v/n


def quat_matrix(q):
    x,y,z,w = unit(np.asarray(q,dtype=float))
    return np.array([[1-2*(y*y+z*z),2*(x*y-z*w),2*(x*z+y*w)],
                     [2*(x*y+z*w),1-2*(x*x+z*z),2*(y*z-x*w)],
                     [2*(x*z-y*w),2*(y*z+x*w),1-2*(x*x+y*y)]])


def matrix_quat(m):
    # Stable extraction using the largest diagonal term, including near 180°.
    t=np.array([1+m[0,0]-m[1,1]-m[2,2],1-m[0,0]+m[1,1]-m[2,2],
                1-m[0,0]-m[1,1]+m[2,2],1+np.trace(m)])
    i=int(np.argmax(t)); s=math.sqrt(max(t[i],0))*2
    if i==0:q=[s/4,(m[0,1]+m[1,0])/s,(m[0,2]+m[2,0])/s,(m[2,1]-m[1,2])/s]
    elif i==1:q=[(m[0,1]+m[1,0])/s,s/4,(m[1,2]+m[2,1])/s,(m[0,2]-m[2,0])/s]
    elif i==2:q=[(m[0,2]+m[2,0])/s,(m[1,2]+m[2,1])/s,s/4,(m[1,0]-m[0,1])/s]
    else:q=[(m[2,1]-m[1,2])/s,(m[0,2]-m[2,0])/s,(m[1,0]-m[0,1])/s,s/4]
    return unit(np.array(q)).tolist()


def axis_rotation(axis, theta):
    x,y,z=unit(axis)
    k=np.array([[0,-z,y],[z,0,-x],[-y,x,0]])
    return np.eye(3)+math.sin(theta)*k+(1-math.cos(theta))*(k@k)


def swing(a,b,max_angle=MAX_SWING):
    a,b=unit(a),unit(b)
    dot=float(np.clip(a@b,-1,1)); angle=math.acos(dot)
    axis=np.cross(a,b)
    if np.linalg.norm(axis)<1e-8:
        if dot>0:return np.eye(3)
        raise ValueError("Opposed joint directions; incompatible pose drivers")
    if angle>max_angle:
        raise ValueError(f"Required joint correction {math.degrees(angle):.1f}° exceeds safe experimental range; use matching relaxed standing references")
    return axis_rotation(axis,angle)


def fuse_direction(front,side,side_lateral=False):
    """Front coronal direction, side sagittal inclination; no length changes."""
    f=unit(front); s=unit(side)
    xy=unit(f[:2])
    # Near-horizontal shoulder branches use depth fraction, rather than an
    # unstable z/y slope. Long axial chains use sagittal projected angle.
    if side_lateral:
        z=float(s[2])
    else:
        yz=unit(s[1:])
        if abs(f[1])>.15 and abs(s[1])>.15 and f[1]*s[1]<0:
            raise ValueError("Inconsistent vertical joint direction between views")
        z=float(yz[1])
    z=float(np.clip(z,-.999,.999))
    return np.r_[xy*math.sqrt(1-z*z),z]


class Model:
    def __init__(self, data):
        self.doc, self.bin = self._parse(data)
        d=self.doc
        if len(d.get("skins",[]))!=1:
            raise ValueError("Expected one MHR skin")
        self.skin=d["skins"][0]; self.nodes=d["nodes"]
        self.ids={}
        for j in self.skin["joints"]:
            name=self.nodes[j].get("name","")
            if not name.startswith("bone_") or not name[5:].isdigit():
                raise ValueError("Expected native numbered MHR bones")
            self.ids[int(name[5:])]=j
        if set(self.ids)!=set(range(127)) or len(self.skin["joints"])!=127:
            raise ValueError("Expected 127 distinct numbered MHR bones")
        self.parents={}
        for i,n in enumerate(self.nodes):
            for j in n.get("children",[]):
                if j in self.parents:raise ValueError("Multiple node parents")
                self.parents[j]=i
        for i,p in REQUIRED.items():
            if p>=0 and self.parents.get(self.ids[i])!=self.ids[p]:
                raise ValueError(f"Unsupported MHR joint hierarchy at {i}")
        if self.parents.get(self.ids[0]) in self.ids.values():
            raise ValueError("MHR body world must be a root bone")
        meshes=[(i,n) for i,n in enumerate(self.nodes) if n.get("skin")==0 and "mesh" in n]
        if len(meshes)!=1:raise ValueError("Expected one skinned mesh")
        self.mesh_id,n=meshes[0]
        self.mesh=d["meshes"][n["mesh"]]
        if len(self.mesh["primitives"])!=1:raise ValueError("Expected one body mesh primitive")
        self.prim=self.mesh["primitives"][0]
        # Comfy exports a weights-only pose clip in the debug GLBs. Changing
        # static joint TRS would otherwise be overridden by a rotation clip.
        for anim in d.get("animations",[]):
            for channel in anim["channels"]:
                t=channel["target"]
                if t.get("path")!="weights" or t.get("node")!=self.mesh_id:
                    raise ValueError("Expected a weights-only MHR pose clip")
        self.update()

    @staticmethod
    def _parse(data):
        if len(data)<28:raise ValueError("Truncated GLB")
        magic,ver,sz,l,typ=struct.unpack_from("<4s4I",data)
        if magic!=b"glTF" or ver!=2 or sz!=len(data) or typ!=0x4e4f534a or l>len(data)-28:
            raise ValueError("Invalid GLB header")
        d=json.loads(data[20:20+l]); n,b=struct.unpack_from("<2I",data,20+l)
        if b!=0x004e4942 or 28+l+n!=len(data):raise ValueError("Expected one embedded BIN chunk")
        if len(d.get("buffers",[]))!=1 or d["buffers"][0].get("uri"):
            raise ValueError("Expected embedded GLB buffer")
        return d,data[28+l:]

    def array(self,i):
        a=self.doc["accessors"][i]; b=self.doc["bufferViews"][a["bufferView"]]
        if a.get("sparse") or b.get("byteStride") or b.get("buffer",0)!=0 or a.get("normalized"):
            raise ValueError("Unsupported MHR accessor")
        dt={5125:"<u4",5123:"<u2",5126:"<f4",5121:"u1"}[a["componentType"]]
        n={"SCALAR":1,"VEC3":3,"VEC4":4,"MAT4":16}[a["type"]]
        return np.frombuffer(self.bin,dt,count=a["count"]*n,offset=b.get("byteOffset",0)+a.get("byteOffset",0)).reshape(a["count"],n)

    def update(self):
        self.world={}
        def visit(i,p):
            n=self.nodes[i]
            if "matrix" in n:raise ValueError("Expected decomposed MHR node transforms")
            m=np.eye(4); m[:3,:3]=quat_matrix(n.get("rotation",[0,0,0,1]))@np.diag(n.get("scale",[1,1,1]))
            m[:3,3]=n.get("translation",[0,0,0])
            self.world[i]=p@m
            for j in n.get("children",[]):visit(j,self.world[i])
        for i in self.doc["scenes"][self.doc.get("scene",0)]["nodes"]:visit(i,np.eye(4))
        self.joints=np.array([self.world[self.ids[i]][:3,3] for i in range(127)])
        if not np.isfinite(self.joints).all():raise ValueError("Non-finite joint transform")

    def canonical(self):
        axis=self.joints[2]-self.joints[18]
        if np.linalg.norm(axis[[0,2]])<.01:raise ValueError("Cannot align anatomical hip axis")
        return axis_rotation([0,1,0],math.atan2(axis[2],axis[0]))

    def rotate(self,i,rotation):
        n=self.ids[i]; p=self.parents.get(n)
        parent=self.world[p][:3,:3] if p is not None else np.eye(3)
        if not np.allclose(parent.T@parent,np.eye(3),atol=1e-5):
            raise ValueError("Non-rigid parent; correct unscaled extraction only")
        current=quat_matrix(self.nodes[n].get("rotation",[0,0,0,1]))
        self.nodes[n]["rotation"]=matrix_quat(parent.T@rotation@parent@current)
        self.update()

    def aim(self,i,j,direction):
        self.rotate(i,swing(self.joints[j]-self.joints[i],direction))

    def vertices(self):
        a=self.prim["attributes"];v=self.array(a["POSITION"]).astype(float)
        targets=self.prim.get("targets",[])
        weights=np.asarray(self.nodes[self.mesh_id].get("weights",self.mesh.get("weights",[0]*len(targets))),float)
        if self.doc.get("animations"):
            anim=self.doc["animations"][0]
            for c in anim["channels"]:
                s=anim["samplers"][c["sampler"]]
                if s.get("interpolation","LINEAR") not in ("LINEAR","STEP"):
                    raise ValueError("Unsupported MHR morph interpolation")
                weights=self.array(s["output"]).ravel()[:len(targets)]
        if len(weights)!=len(targets):raise ValueError("Wrong MHR morph count")
        for w,t in zip(weights,targets):
            if w:v+=w*self.array(t["POSITION"])
        ids=self.array(a["JOINTS_0"]); ws=self.array(a["WEIGHTS_0"])
        ibm=self.array(self.skin["inverseBindMatrices"]).reshape(-1,4,4).transpose(0,2,1)
        mats=np.stack([self.world[j] for j in self.skin["joints"]])@ibm
        v4=np.c_[v,np.ones(len(v))]
        # Weighted transform in world space; inverse binds are not rewritten.
        out=np.einsum("nki,nk->ni",np.einsum("nkij,nj->nki",mats[ids],v4),ws)[:,:3]
        if not np.isfinite(out).all():raise ValueError("Non-finite skinned vertex")
        return out

    def metrics(self):
        v=self.vertices(); r=self.canonical()
        p=self.joints@r.T;v=v@r.T
        lo=v.min(axis=0);hi=v.max(axis=0);h=p[113]-p[1]
        foot=[]
        # Sole height near each ankle (exclude overlapping opposite foot).
        for i,j in ((4,20),(20,4)):
            mask=(np.linalg.norm(v[:,[0,2]]-p[i,[0,2]],axis=1)<np.linalg.norm(v[:,[0,2]]-p[j,[0,2]],axis=1)) & (v[:,1]<lo[1]+.18)
            foot.append(float(v[mask,1].min()-lo[1]) if mask.any() else None)
        return dict(height_m=float(hi[1]-lo[1]),width_m=float(hi[0]-lo[0]),depth_m=float(hi[2]-lo[2]),
                    head_forward_m=float(h[2]),head_lateral_m=float(h[0]),
                    sagittal_deg=math.degrees(math.atan2(h[2],h[1])),
                    coronal_deg=math.degrees(math.atan2(h[0],h[1])),
                    shoulder_height_delta_m=float(p[75,1]-p[39,1]),
                    ankle_height_delta_m=float(p[4,1]-p[20,1]),sole_clearance_m=foot)

    def wrap(self,scale,translation,name):
        scene=self.doc["scenes"][self.doc.get("scene",0)]
        n=len(self.nodes);self.nodes.append(dict(name=name,children=scene["nodes"][:],
                    scale=[scale]*3,translation=list(translation)))
        scene["nodes"]=[n];self.parents.update({i:n for i in self.nodes[n]["children"]});self.update()

    def encode(self):
        j=json.dumps(self.doc,separators=(",",":"),allow_nan=False).encode()
        j+=b" "*(-len(j)%4)
        return struct.pack("<4s4I",b"glTF",2,28+len(j)+len(self.bin),len(j),0x4e4f534a)+j+struct.pack("<2I",len(self.bin),0x004e4942)+self.bin


def reconstruct(front_bytes,side_bytes,height_m):
    """Return corrected GLB, uniformly calibrated GLB and diagnostic report."""
    if not .8<=height_m<=2.5:raise ValueError("Invalid height calibration")
    front,side=Model(front_bytes),Model(side_bytes)
    before=front.metrics();side_metrics=side.metrics()
    fc,sc=front.canonical(),side.canonical()
    f=front.joints@fc.T; s=side.joints@sc.T
    # Guard: only relaxed upright sources, not prone, squatting or deliberately tilted.
    for j in (f,s):
        if j[113,1]-j[1,1]<.35 or j[1,1]-min(j[4,1],j[20,1])<.5 or abs(j[4,1]-j[20,1])>.12:
            raise ValueError("Use relaxed upright front and side extractions")
    def diff(j,i,k):return j[k]-j[i]
    for i,j in SPINE:
        target=fuse_direction(diff(f,i,j),diff(s,i,j))
        front.aim(i,j,fc.T@target)

    # Re-aim paired branches using the average of near/far side sagittal
    # directions, preserving the front-view lateral directions independently.
    # Leave the short clavicle base attached to the corrected chest.
    for pair in PAIRS:
        a,b=pair
        side_mean=unit(diff(s,*a))+unit(diff(s,*b))
        # For opposite-facing clavicles the horizontal components cancel;
        # preserve depth for each corresponding side instead.
        for i,j in pair:
            target=fuse_direction(diff(f,i,j),diff(s,i,j) if i in (38,74) else side_mean,
                                  side_lateral=i in (38,74))
            front.aim(i,j,fc.T@target)

    # Feet keep the original front-world orientations: no accidental ankle
    # pitch caused by re-aiming the shins. Grounding is applied to evaluated skin.
    original=Model(front_bytes)
    for i in (4,20):
        target=original.world[original.ids[i]][:3,:3]
        actual=front.world[front.ids[i]][:3,:3]
        front.rotate(i,target@actual.T)

    corrected=front.metrics()
    if abs(corrected["head_forward_m"]-side_metrics["head_forward_m"])>.055:
        raise ValueError("Corrected head position disagrees with side reference")
    if abs(corrected["head_lateral_m"]-before["head_lateral_m"])>.035:
        raise ValueError("Corrected head position disagrees with front reference")
    # Use a rigid translation only; avoid scaling the armature or modifying
    # bind data. The original yaw is retained (viewer aligns it independently).
    v=front.vertices(); hip=front.joints[1]
    front.wrap(1.,[-hip[0],-float(v[:,1].min()),-hip[2]],"neutral_grounded")
    corrected=front.metrics()
    scale=float(height_m/corrected["height_m"])
    if not .7<=scale<=1.35:raise ValueError("Implausible height correction")
    unscaled=front.encode()
    front.wrap(scale,[0,0,0],"height_calibration")
    calibrated=front.metrics()
    if abs(calibrated["height_m"]-height_m)>1e-5:raise ValueError("Height calibration failed")
    return unscaled,front.encode(),dict(method="mhr-two-view-direction-fusion-v1",
        front=before,side=side_metrics,corrected=corrected,calibrated=calibrated,
        scale_factor=scale,target_height_m=height_m,
        warnings=["Experimental two-view pose fusion, not a multi-camera metric reconstruction.",
                  "Front mesh, shape and proportions retained; no new shape fitting or skin weight changes.",
                  "No contact optimization or collision solve; inspect hands, shoulders, feet and mesh before adoption."])
