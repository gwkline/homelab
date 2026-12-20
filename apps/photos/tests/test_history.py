import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


class History(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.db = Path(directory.name) / "private.db"

    def command(self, *args, code=0):
        result = subprocess.run([sys.executable, "-B", "history.py", self.db, *map(str, args)],
                                text=True, capture_output=True, check=False)
        self.assertEqual(result.returncode, code, result.stderr)
        self.assertEqual(result.stderr, "")
        self.assertNotIn("private", result.stdout)
        self.assertNotIn(str(self.db.parent), result.stdout)
        return json.loads(result.stdout)

    def test_unavailable_and_empty_are_distinct(self):
        self.assertEqual(self.command("summary", code=1), {"status": "unavailable"})
        self.assertFalse(self.db.exists())
        self.command("init")
        self.assertEqual(self.db.stat().st_mode & 0o777, 0o600)
        self.command("init", code=1)
        empty = {"recent": [], "last_pass": None}
        self.assertEqual(self.command("summary")["local"], {"backup": empty, "drill": empty})
        self.db.chmod(0o644)
        self.command("summary", code=1)
        self.db.unlink()
        self.db.write_bytes(b"private data")
        self.db.chmod(0o600)
        self.command("summary", code=1)

    def test_destination_isolation_and_bounded_history(self):
        self.command("init")
        self.command("backup", "local", "--finished", 10, "--point", 1, "--passed")
        self.command("backup", "local", "--finished", 10, "--failed", code=1)
        for when in range(11, 20):
            self.command("backup", "local", "--finished", when, "--failed")
        result = self.command("summary")
        backup = result["local"]["backup"]
        self.assertEqual([event["finished"] for event in backup["recent"]], list(range(19, 12, -1)))
        self.assertEqual(backup["last_pass"], {"finished": 10, "point": 1, "passed": True})
        self.assertIsNone(result["local"]["drill"]["last_pass"])
        self.assertEqual(result["offsite"]["backup"]["recent"], [])

    def test_drill_requires_explicit_confirmation(self):
        self.command("init")
        drill = ["drill", "offsite", "--point", 10, "--started", 20, "--finished", 80]
        checks = ["--files", "--isolated", "--library", "--privacy"]
        for missing in checks:
            self.command(*drill, "--passed", *(c for c in checks if c != missing), code=1)
        self.command(*drill, "--passed", *checks)
        self.command("drill", "offsite", "--started", 100, "--finished", 120, "--failed")
        history = self.command("summary")["offsite"]["drill"]
        self.assertEqual(history["last_pass"], {"finished": 80, "passed": True, "point": 10, "seconds": 60})
        self.assertFalse(history["recent"][0]["passed"])

    def test_invalid_dates(self):
        self.command("init")
        self.command("backup", "local", "--finished", 10, "--passed", code=1)
        self.command("backup", "local", "--point", 11, "--finished", 10, "--passed", code=1)
        self.command("backup", "local", "--finished", 10**20, "--failed", code=1)
        self.command("drill", "local", "--started", 10, "--finished", 9, "--failed", code=1)
