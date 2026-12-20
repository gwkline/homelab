import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

import publish


class Publish(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.source = self.root / "private"
        self.output = self.root / "export"
        self.output.mkdir(mode=0o750)
        self.disk = self.output / "disk.json"
        self.sample = {"format": 1, "observed_at": 100, "findings": ["ready"],
                       "media": {"available_bytes": 25, "capacity_bytes": 100}}
        self.source.touch(mode=0o600)

    def test_disk_allowlist_and_replacement(self):
        data = dict(self.sample, path="private", media=dict(self.sample["media"], label="private"))
        self.source.write_text(json.dumps(data))
        publish.publish("disk", self.source, self.output, 400)
        self.assertEqual(json.loads(self.disk.read_text()), self.sample)
        self.assertEqual(self.disk.stat().st_mode & 0o777, 0o640)
        with self.disk.open() as previous:
            failed = dict(self.sample, observed_at=500, findings=["unverified"], media=None)
            self.source.write_text(json.dumps(failed))
            publish.publish("disk", self.source, self.output, 500)
            self.assertEqual(json.load(previous), self.sample)
            self.assertEqual(json.loads(self.disk.read_text()), failed)
        self.assertEqual(list(self.output.iterdir()), [self.disk])

    def test_invalid_inputs_keep_old_timestamp(self):
        self.disk.write_text("old")
        for data in [dict(self.sample, observed_at=101), dict(self.sample, findings=["private"]),
                     dict(self.sample, media=None), dict(self.sample, findings=["pressure"]),
                     dict(self.sample, media={"available_bytes": False, "capacity_bytes": 1})]:
            self.source.write_text(json.dumps(data))
            with self.assertRaises(ValueError):
                publish.publish("disk", self.source, self.output, 100)
        self.assertEqual(self.disk.read_text(), "old")

    def test_recovery_exports_only_summary(self):
        self.source.unlink()
        command = [sys.executable, "-B", "history.py", self.source]
        subprocess.run([*command, "init"], check=True, capture_output=True)
        subprocess.run([*command, "backup", "local", "--finished", "50", "--failed"],
                       check=True, capture_output=True)
        publish.publish("recovery", self.source, self.output, 100)
        report = self.output / "recovery.json"
        self.assertEqual(list(self.output.iterdir()), [report])
        self.assertNotIn("private", report.read_text())
        summary = json.loads(report.read_text())
        self.assertEqual(summary["observed_at"], 100)
        self.assertFalse(summary["local"]["backup"]["recent"][0]["passed"])

    def test_reject_unsafe_paths(self):
        self.source.write_text(json.dumps(self.sample))
        link = self.root / "link"
        link.symlink_to(self.source)
        with self.assertRaises(ValueError):
            publish.publish("disk", link, self.output, 100)
        with self.assertRaises(ValueError):
            publish.publish("disk", self.source, self.root, 100)
        other = self.output / "recovery.json"
        other.touch()
        with self.assertRaises(ValueError):
            publish.publish("disk", self.source, self.output, 100)
        other.unlink()
        self.output.chmod(0o755)
        with self.assertRaises(ValueError):
            publish.publish("disk", self.source, self.output, 100)
