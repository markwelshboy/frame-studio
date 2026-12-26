import hashlib
import json
import math
import tempfile
import unittest
from pathlib import Path

import numpy as np
import character_lab as L
import character_viewer as C
from character_pilot.neutral_reconstruction import Model, axis_rotation, reconstruct
from character_pilot.pose_transfer import hierarchy, lengths, transfer
from test_neutral_reconstruction import synthetic


class PoseTransferTests(unittest.TestCase):
    def setUp(self):
        self.canonical, _, _ = reconstruct(synthetic(.28,.02), synthetic(.06,.18), 1.75)
        driver = Model(synthetic(.1,.05))
        driver.rotate(0, axis_rotation([1,0,0], math.pi/2))
        driver.rotate(39, axis_rotation([0,1,0], .6))
        # Source has different proportions; these must not transfer.
        driver.nodes[driver.ids[3]]["translation"] = [0,-.55,0]
        driver.update()
        self.driver = driver.encode()

    def test_retarget_preserves_shape_and_lengths(self):
        result, report = transfer(self.canonical,self.driver)
        original, output, driver = map(Model,(self.canonical,result,self.driver))
        self.assertEqual(original.bin,output.bin)
        self.assertEqual(original.doc["meshes"],output.doc["meshes"])
        self.assertEqual(original.doc["skins"],output.doc["skins"])
        self.assertEqual(original.doc["animations"],output.doc["animations"])
        for i in original.ids:
            self.assertEqual(original.nodes[original.ids[i]].get("translation"),output.nodes[output.ids[i]].get("translation"))
            np.testing.assert_allclose(output.world[output.ids[i]][:3,:3],driver.world[driver.ids[i]][:3,:3],atol=1e-6)
        np.testing.assert_allclose(lengths(original,hierarchy(original)),lengths(output,hierarchy(output)),atol=1e-6)
        self.assertAlmostEqual(float(output.vertices()[:,1].min()),0,places=6)
        self.assertEqual(report["joint_count"],127)
        self.assertLess(report["max_bone_length_error_m"],1e-6)

    def test_scaled_driver_rejected(self):
        m=Model(self.driver);m.wrap(1.12,[0,0,0],"scaled")
        with self.assertRaisesRegex(ValueError,"unscaled"):
            transfer(self.canonical,m.encode())

    def test_catalog_and_shared_calibration(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d);trial=root/"trial-01";trial.mkdir()
            (trial/"manifest.json").write_text(json.dumps({"height_m":1.75}))
            (trial/"standing.glb").write_bytes(synthetic(.28,.02))
            (trial/"prone.glb").write_bytes(self.driver)
            sha=hashlib.sha256(self.canonical).hexdigest()
            (trial/"canonical").mkdir()
            (trial/"canonical"/(sha+".glb")).write_bytes(self.canonical)
            ptr=trial/"canonical.json";ptr.write_text(json.dumps({"schema":1,"sha256":sha}))
            state={"pose_base":"source","rotation_deg":[0,0,0],"translation_m":[0,0,0],
                   "metric":True,"joints":{},"support":{"mode":"table","height_m":.78,"xray":False}}
            req=dict(trial=trial.name,pose="canonical",source_sha256=sha,state=state)
            cal=L.save(root,{**req,"action":"calibration","confirmed":True,"raw_extents_m":[.45,1.71,.3]})["calibration"]
            payload={**req,"action":"transfer_pose","driver_pose":"prone","canonical_sha256":sha}
            with self.assertRaises(ValueError):
                L.save(root,{**payload,"canonical_sha256":"0"*64})
            result=L.save(root,payload)
            self.assertEqual(result["pose"],"canonical-prone")
            entry,assets=C.trial_catalog(root,trial.name)
            self.assertEqual(entry["preferred_pose"],"canonical")
            model=next(p for p in entry["models"] if p["id"]=="canonical-prone")
            self.assertEqual(C.asset(root,trial.name,model["url"].split("/")[-1]),assets["mesh-canonical-prone"])
            self.assertEqual(L.get(root,trial.name,"canonical-prone")["calibration"],cal)
            self.assertIsNone(L.get(root,trial.name,"prone")["calibration"])
            self.assertEqual((trial/"prone.glb").read_bytes(),self.driver)
            self.assertEqual((trial/"canonical"/(sha+".glb")).read_bytes(),self.canonical)
            # Source hashes link revisions to transfer output, not the old standing mesh.
            record=result["transfer"]
            r=L.save(root,{**req,"pose":"canonical-prone","source_sha256":record["sha256"],"action":"revision","name":"Placed prone","scale_basis_m":1.71})
            self.assertFalse(L.get(root,trial.name,"canonical-prone")["revisions"][0]["stale"])
            new_driver=Model(self.driver);new_driver.rotate(39,axis_rotation([0,1,0],.2))
            (trial/"prone.glb").write_bytes(new_driver.encode())
            L.save(root,payload)
            self.assertTrue(L.get(root,trial.name,"canonical-prone")["revisions"][0]["stale"])
            # Adopting a different canonical source hides obsolete transfers.
            another=synthetic(.12,.01);sha2=hashlib.sha256(another).hexdigest()
            (trial/"canonical"/(sha2+".glb")).write_bytes(another)
            ptr.write_text(json.dumps({"schema":1,"sha256":sha2}))
            self.assertIsNone(C.asset(root,trial.name,"mesh-canonical-prone"))
