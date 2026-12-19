import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


class Inventory(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.a, self.b = [Path(tmp.name, name) for name in ("export", "backup")]
        self.a.mkdir()
        self.b.mkdir()

    def check(self, code, *extra):
        run = subprocess.run([sys.executable, "inventory.py", self.a, "--annual-gb", "250", *extra],
                             capture_output=True, text=True, check=False)
        self.assertEqual(run.returncode, code, run.stderr)
        self.assertNotIn(str(self.a), run.stdout + run.stderr)
        self.assertNotIn("private", run.stdout + run.stderr)
        return json.loads(run.stdout) if run.stdout else None

    def test_estimate(self):
        self.check(1)
        for name in ("private.HEIC", "private.mov", "private.xmp"):
            (self.a / name).write_bytes(b"x")
        result = self.check(0)
        self.assertEqual(result["primary_gb_3y"], 1201)
        self.assertEqual(result["status"], "estimate_only")
        for key in ("photos", "videos", "other"):
            self.assertEqual(result["export"][key], 1)

    def test_duplicates_renames_and_corruption(self):
        for name in ("private.jpg", "extra.jpg"):
            (self.a / name).write_bytes(b"a")
        (self.b / "renamed.jpg").write_bytes(b"a")
        self.assertEqual(self.check(1, "--copy", self.b)["missing"], 1)
        (self.b / "copy.jpg").write_bytes(b"b")
        result = self.check(1, "--copy", self.b)
        self.assertEqual((result["missing"], result["extra"]), (1, 1))
        (self.b / "copy.jpg").write_bytes(b"a")
        self.assertEqual(self.check(0, "--copy", self.b)["status"], "matched")

    def test_incomplete_and_overlapping(self):
        (self.a / "private.jpg").write_bytes(b"a")
        (self.a / "private.icloud").touch()
        (self.a / "link").symlink_to(self.b)
        (self.a / "empty").touch()
        (self.a / "private.photoslibrary").mkdir()
        result = self.check(1)
        self.assertEqual(result["export"]["unresolved"], 4)
        self.assertNotIn("primary_gb_3y", result)
        self.check(2, "--copy", self.a)
        self.check(2, "--copy", self.a.parent)
