import json
import tempfile
import unittest
from pathlib import Path
import character_lab as L


class LabTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.trial = self.root / "trial-01"
        self.trial.mkdir()
        (self.trial / "manifest.json").write_text(json.dumps({"height_m": 1.75}))
        (self.trial / "standing.glb").write_bytes(b"standing")
        (self.trial / "prone.glb").write_bytes(b"prone")
        self.state = {"pose_base":"source","rotation_deg":[0,10,-5],"translation_m":[0,.78,0],
                      "metric":True,"joints":{"1":[5,0,0]},"support":{"mode":"table","height_m":.78,"xray":False}}

    def request(self, pose, action, **kwargs):
        return {"trial":"trial-01","pose":pose,"action":action,
                "source_sha256":L.checksum(self.trial/(pose+".glb")),"state":self.state,**kwargs}

    def test_revision_and_source_identity(self):
        p = self.trial/"prone.glb"
        old = p.read_bytes()
        r = L.save(self.root,self.request("prone","revision",name="Level prone",scale_basis_m=1.67))["revision"]
        data = L.get(self.root,"trial-01","prone")
        self.assertEqual(data["revisions"][0]["state"],self.state)
        self.assertEqual(data["revisions"][0]["id"],r["id"])
        self.assertFalse(L.get(self.root,"trial-01","standing")["revisions"])
        self.assertEqual(p.read_bytes(),old)
        p.write_bytes(b"changed")
        self.assertTrue(L.get(self.root,"trial-01","prone")["revisions"][0]["stale"])
        with self.assertRaises(ValueError):
            L.save(self.root,{**self.request("prone","revision",name="Stale"),"source_sha256":r["source_sha256"]})

    def test_shared_calibration(self):
        c=L.save(self.root,self.request("standing","calibration",confirmed=True,raw_extents_m=[.45,1.72,.44]))["calibration"]
        self.assertAlmostEqual(c["scale_factor"],1.75/1.72)
        self.assertEqual(L.get(self.root,"trial-01","prone")["calibration"],c)
        L.save(self.root,self.request("standing","reset_calibration"))
        self.assertIsNone(L.get(self.root,"trial-01","prone")["calibration"])

    def test_reject_invalid(self):
        for p, a, kw in [("prone","calibration",{"confirmed":True,"raw_extents_m":[.5,.4,1.7]}),
                         ("standing","calibration",{"confirmed":True,"raw_extents_m":[.5,.4,1.7]}),
                         ("standing","calibration",{"confirmed":False,"raw_extents_m":[.5,1.7,.4]})]:
            with self.assertRaises(ValueError):
                L.save(self.root,self.request(p,a,**kw))
        for bad in [float("nan"),181,-181]:
            self.state["rotation_deg"][0]=bad
            with self.assertRaises(ValueError):
                L.save(self.root,self.request("standing","revision",name="x"))
        with self.assertRaises(ValueError):
            L.get(self.root,"../trial-01","standing")

    def test_semantic_revision_and_shared_pose_library(self):
        self.state["rig"] = {"left_hand": 3, "right_hand": 4}
        self.state["pins"] = {"left_hand": [.2, .8, .3]}
        self.state["support"]["mode"] = "bed"
        revision = L.save(self.root, self.request("prone", "revision", name="Semantic"))["revision"]
        self.assertEqual(revision["state"], self.state)
        preset = {"name":"Prone arms", "bones":{"left_hand":{"name":"l_hand","q":[0,0,0,1]}}, "frame":[0,0,0,1]}
        p = L.save(self.root, self.request("prone", "preset", preset=preset))["preset"]
        self.assertEqual(L.get(self.root,"trial-01","standing")["presets"],[p])
        with self.assertRaises(ValueError):
            L.save(self.root,self.request("prone","preset",preset={**preset,"frame":[0,0,0,0]}))
        self.state["rig"]["right_hand"] = 3
        with self.assertRaises(ValueError):
            L.validate_state(self.state)

    def test_surface_relative_stance_roundtrip(self):
        self.state["support"] = {"mode":"wall","height_m":.1,"xray":False,"wall_z_m":.7}
        stance = {"contacts":{"left_hand":"wall","left_foot":"floor"},
                  "targets":{"left_hand":{"surface":"wall","uv":[.2,1.1]}},
                  "friction":.65,"depth_m":-.04,"assist":True}
        self.state["stance"] = stance
        revision = L.save(self.root,self.request("standing","revision",name="Wall brace"))["revision"]
        self.assertEqual(revision["state"],self.state)
        self.assertEqual(L.get(self.root,"trial-01","standing")["revisions"][0]["state"], self.state)
        self.state["stance"] = {**stance,"engagement":{"neck":.3,"core":.7,"arms":.85,"legs":.8}}
        r = L.save(self.root,self.request("standing","revision",name="Engaged brace"))["revision"]
        self.assertEqual(r["state"],self.state)
        self.assertEqual(L.get(self.root,"trial-01","standing")["revisions"][0]["state"],self.state)
        for bad in [
            {**stance,"engagement":{"neck":.3,"core":.7,"arms":.85}},
            {**stance,"engagement":{"neck":.3,"core":.7,"arms":.85,"legs":1.5}},
            {**stance,"engagement":{"neck":.3,"core":.7,"arms":True,"legs":.8}},
            {**stance,"contacts":{"head":"unknown"}},
            {**stance,"targets":{"left_hand":{"surface":"floor","uv":[.2,1.1]}}},
            {**stance,"targets":{"left_hand":{"surface":"wall","uv":[.2,float("nan")]}}},
            {**stance,"friction":-1},
            {**stance,"depth_m":.3},
        ]:
            self.state["stance"] = bad
            with self.assertRaises(ValueError): L.validate_state(self.state)

    def test_symlink(self):
        with tempfile.TemporaryDirectory() as external:
            (self.trial/"character_lab").symlink_to(external,target_is_directory=True)
            with self.assertRaises(ValueError):
                L.save(self.root,self.request("standing","revision",name="Unsafe"))
            self.assertFalse(list(Path(external).iterdir()))

if __name__=="__main__":
    unittest.main()
