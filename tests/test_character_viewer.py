import json
import tempfile
import unittest
from pathlib import Path
import character_viewer as C


class CatalogTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.trial = self.root / "trial-01"
        self.trial.mkdir()
        self.ref = self.root / "front_2.png"
        self.ref.write_bytes(b"fake")
        self.glb = self.trial / "standing.glb"
        self.glb.write_bytes(b"fake")
        self.manifest = {"height_m": 1.75, "refs": [str(self.ref)],
                         "drivers": {"standing": str(self.ref)}}
        self.save()

    def save(self):
        (self.trial / "manifest.json").write_text(json.dumps(self.manifest))

    def test_catalog(self):
        t = C.catalog(self.root)["trials"][0]
        self.assertEqual(t["height_m"], 1.75)
        self.assertEqual(t["models"][0]["id"], "standing")
        self.assertEqual(t["references"][0]["name"], "front_2.png")
        self.assertEqual(C.asset(self.root, "trial-01", "mesh-standing"), self.glb)
        self.assertEqual(C.asset(self.root, "trial-01", "driver-standing"), self.ref)
        self.assertIsNone(C.asset(self.root, "trial-01", "manifest.json"))

    def test_escape(self):
        with tempfile.TemporaryDirectory() as ext:
            outside = Path(ext) / "private.png"
            outside.write_bytes(b"private")
            self.manifest["refs"] = [str(outside)]
            self.manifest["drivers"]["standing"] = str(outside)
            self.save()
            self.assertIsNone(C.asset(self.root, "trial-01", "ref-0"))
            self.assertIsNone(C.asset(self.root, "trial-01", "driver-standing"))
            self.ref.unlink()
            self.ref.symlink_to(outside)
            self.manifest["refs"] = [str(self.ref)]
            self.save()
            self.assertIsNone(C.asset(self.root, "trial-01", "ref-0"))
        self.assertIsNone(C.asset(self.root, "../trial-01", "mesh-standing"))
        self.assertIsNone(C.asset(self.root, "trial-01", "../../front_2.png"))
        self.assertIsNone(C.vendor_file("../../app.py"))

    def test_bad_manifest(self):
        self.manifest["height_m"] = "NaN"
        self.save()
        self.assertFalse(C.catalog(self.root)["trials"])
        self.assertEqual(C.catalog(self.root)["skipped"][0]["name"], "trial-01")


if __name__ == "__main__":
    unittest.main()
