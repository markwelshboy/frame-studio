import json
import struct
import unittest

import numpy as np

from character_pilot.neutral_reconstruction import Model, REQUIRED, fuse_direction, reconstruct, quat_matrix, matrix_quat, axis_rotation


def synthetic(lean, sway):
    """Small self-contained MHR-shaped synthetic GLB, no private source data."""
    parents={i:1 for i in range(2,127)}
    parents.update({i:p for i,p in REQUIRED.items() if p>=0})
    parents.update({5:4,6:5,7:6,21:20,22:21,23:22})
    pos=np.zeros((127,3));pos[1]=[0,.9,0]
    for i,x in ((2,.08),(18,-.08)):
        pos[i]=[x,.88,0]
        pos[i+1]=[x,.46,0]
        pos[i+2]=[x,.06,-.025]
        for k in range(3,7):pos[i+k]=[x,.04,.075*(k-2)/4]
    for i,y in ((34,.94),(35,1.04),(36,1.15),(37,1.30),(110,1.40),(113,1.52),(126,1.69)):
        pos[i]=[sway*(y-.9),y,lean*(y-.9)]
    for c,sign in ((38,-1),(74,1)):
        pos[c]=pos[37]+[sign*.03,.03,.06]
        pos[c+1]=pos[c]+[sign*.13,.015,-.035]
        pos[c+2]=pos[c+1]+[sign*.03,-.26,-.025]
        pos[c+3]=pos[c+2]+[0,-.08,0]
        pos[c+4]=pos[c+2]+[0,-.27,.025]
    nodes=[dict(name=f"bone_{i:03d}",translation=(pos[i]-pos[parents[i]] if i else pos[i]).tolist(),
                rotation=[0,0,0,1],children=[]) for i in range(127)]
    for i,p in parents.items():nodes[p]["children"].append(i)
    nodes.append(dict(mesh=0,skin=0))
    # An embedded triangle mesh with weighted vertices at the feet/head,
    # sufficient to check actual world-space height and bind preservation.
    verts=[]; joints=[]
    for i in (4,20,126,113,37,1,39,75):
        for x,y,z in ((-.015,-.03,-.015),(.015,.03,.015),(.015,-.03,.015)):
            verts.append(pos[i]+[x,y,z]);joints.append([i,0,0,0])
    v=np.asarray(verts,dtype="<f4")
    ibm=np.repeat(np.eye(4)[None],127,axis=0);ibm[:,:3,3]=-pos
    buffers=[];acc=[];views=[]
    def add(x,typ,component):
        off=sum(len(b) for b in buffers);raw=x.tobytes();buffers.append(raw+b"\0"*(-len(raw)%4))
        views.append(dict(buffer=0,byteOffset=off,byteLength=len(raw)))
        acc.append(dict(bufferView=len(views)-1,componentType=component,count=len(x),type=typ))
        return len(acc)-1
    attrs=dict(POSITION=add(v,"VEC3",5126),JOINTS_0=add(np.array(joints,dtype="<u2"),"VEC4",5123),
               WEIGHTS_0=add(np.tile([1,0,0,0],(len(v),1)).astype("<f4"),"VEC4",5126))
    inverse=add(ibm.transpose(0,2,1).astype("<f4"),"MAT4",5126)
    morph=add(np.zeros_like(v),"VEC3",5126)
    time=add(np.array([0],dtype="<f4"),"SCALAR",5126);weight=add(np.array([0],dtype="<f4"),"SCALAR",5126)
    buf=b"".join(buffers)
    d=dict(asset={"version":"2.0"},scene=0,scenes=[{"nodes":[0,127]}],nodes=nodes,
           skins=[dict(joints=list(range(127)),inverseBindMatrices=inverse)],meshes=[dict(primitives=[dict(attributes=attrs,targets=[{"POSITION":morph}])],weights=[0])],
           animations=[dict(samplers=[dict(input=time,output=weight)],channels=[dict(sampler=0,target=dict(node=127,path="weights"))])],
           buffers=[dict(byteLength=len(buf))],bufferViews=views,accessors=acc)
    j=json.dumps(d).encode();j+=b" "*(-len(j)%4)
    return struct.pack("<4s4I",b"glTF",2,28+len(j)+len(buf),len(j),0x4e4f534a)+j+struct.pack("<2I",len(buf),0x004e4942)+buf


class NeutralTests(unittest.TestCase):
    def test_quaternion_roundtrip(self):
        for a in (0,.2,1.6,3.14159):
            m=axis_rotation([1,2,3],a)
            np.testing.assert_allclose(quat_matrix(matrix_quat(m)),m,atol=1e-7)

    def test_direction_fusion(self):
        f=np.array([.02,1,.3]);s=np.array([.2,1,.06])
        d=fuse_direction(f,s)
        self.assertAlmostEqual(d[0]/d[1],.02)
        self.assertAlmostEqual(d[2]/d[1],.06,places=3)
        self.assertAlmostEqual(np.linalg.norm(d),1)

    def test_preserves_bind_and_lengths_then_calibrates(self):
        f=synthetic(.28,.02);s=synthetic(.06,.18)
        corrected,calibrated,diag=reconstruct(f,s,1.75)
        a,b,c=Model(f),Model(corrected),Model(calibrated)
        self.assertEqual(a.bin,b.bin)
        self.assertEqual(b.bin,c.bin)
        self.assertEqual(a.doc["meshes"],b.doc["meshes"])
        self.assertEqual(a.doc["skins"],b.doc["skins"])
        for i,p in REQUIRED.items():
            if p<0:continue
            self.assertAlmostEqual(np.linalg.norm(a.joints[i]-a.joints[p]),
                                   np.linalg.norm(b.joints[i]-b.joints[p]),places=6)
        self.assertAlmostEqual(c.metrics()["height_m"],1.75,places=6)
        self.assertLess(abs(diag["corrected"]["head_forward_m"]-diag["side"]["head_forward_m"]),.02)
        self.assertLess(abs(diag["corrected"]["head_lateral_m"]-diag["front"]["head_lateral_m"]),.02)
        self.assertAlmostEqual(float(b.vertices()[:,1].min()),0,places=6)

    def test_bad_height_and_bad_glb(self):
        f=synthetic(.2,.02)
        with self.assertRaises(ValueError):reconstruct(f,f,10)
        with self.assertRaises(ValueError):reconstruct(b"bad",f,1.75)
