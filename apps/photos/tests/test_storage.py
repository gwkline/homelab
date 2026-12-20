from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import MagicMock, patch

import storage


class Storage(unittest.TestCase):
    def test_root_is_never_accepted(self):
        self.assertEqual(storage.evaluate(Path("/"), "fake", 0)["status"], "missing_or_root")

    @patch("storage.os.statvfs")
    @patch("storage.subprocess.run")
    def test_volume(self, findmnt, statvfs):
        mount = MagicMock()
        mount.resolve.return_value = mount
        mount.is_mount.return_value = False
        self.assertEqual(storage.evaluate(mount, "expected", 0)["status"], "missing_or_root")
        findmnt.assert_not_called()
        mount.is_mount.return_value = True
        findmnt.return_value.stdout = "other"
        self.assertEqual(storage.evaluate(mount, "expected", 0)["status"], "wrong_filesystem")
        findmnt.return_value.stdout = "expected\n"
        stats = SimpleNamespace(f_flag=0, f_bavail=35, f_blocks=100, f_frsize=10)
        statvfs.return_value = stats
        self.assertEqual(storage.evaluate(mount, "expected", 100)["status"], "ready")
        self.assertEqual(storage.evaluate(mount, "expected", 101)["status"], "pressure")
        for stats.f_bavail in (-1, 101):
            self.assertEqual(storage.evaluate(mount, "expected", 0), {"status": "unverified"})
        stats.f_bavail = 35
        stats.f_flag = storage.os.ST_RDONLY
        self.assertEqual(storage.evaluate(mount, "expected", 0)["status"], "read_only")
