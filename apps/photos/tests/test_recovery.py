import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest


class Recovery(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        parent = Path(tmp.name)
        self.root = parent / "source"
        self.record = parent / "reference"
        for folder in ("media", "config"):
            (self.root / folder).mkdir(parents=True)
            (self.root / folder / "private").write_bytes(b"original")
        (self.root / "media" / ".immich").touch()
        (self.root / "media" / "empty").mkdir()
        (self.root / "database.dump").write_bytes(b"metadata")

    def check(self, action, code=0):
        run = subprocess.run([sys.executable, "-B", "recovery.py", action, self.root, self.record],
                             text=True, capture_output=True, check=False)
        self.assertEqual(run.returncode, code)
        self.assertEqual(run.stderr, "")
        self.assertNotIn("private", run.stdout)
        self.assertNotIn(str(self.root), run.stdout)
        self.assertNotIn("sha256", run.stdout)
        return json.loads(run.stdout)

    def test_restore_without_source(self):
        self.check("record")
        self.assertEqual(self.record.stat().st_mode & 0o777, 0o600)
        self.assertNotIn("private", self.record.read_text())
        self.check("record", 1)
        dest = self.root.parent / "restored"
        shutil.copytree(self.root, dest)
        shutil.rmtree(self.root)
        self.root = dest
        self.assertEqual(self.check("verify")["status"], "files_verified")
        (dest / "media" / "private").rename(dest / "media" / "renamed")
        (dest / "database.dump").write_bytes(b"modified")
        (dest / "config" / "private").write_bytes(b"tampered")
        self.assertEqual(self.check("verify", 1)["changed"], ["media", "database", "config"])

    def test_empty_directories_and_markers(self):
        self.check("record")
        folder = self.root / "media" / "empty"
        folder.rmdir()
        self.assertEqual(self.check("verify", 1)["changed"], ["media"])
        folder.mkdir()
        (self.root / "media" / ".immich").unlink()
        self.assertEqual(self.check("verify", 1)["changed"], ["media"])

    def test_refuse_links_and_incomplete_sets(self):
        link = self.root / "media" / "link"
        link.symlink_to(self.root / "config")
        self.check("record", 1)
        link.unlink()
        (self.root / "database.dump").write_bytes(b"")
        self.check("record", 1)
        self.assertFalse(self.record.exists())

    def test_reject_untracked_sections_and_missing_media(self):
        extra = self.root / "external"
        extra.mkdir()
        self.check("record", 1)
        extra.rmdir()
        (self.root / "media" / "private").unlink()
        self.check("record", 1)
        self.assertFalse(self.record.exists())

    def test_reference_must_be_external_and_readable(self):
        self.record = self.root / "config" / "reference"
        self.check("record", 1)
        self.record = self.root.parent / "missing"
        self.check("verify", 1)
        self.record.write_text("broken")
        self.check("verify", 1)
