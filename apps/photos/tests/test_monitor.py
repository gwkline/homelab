import io
import json
from pathlib import Path
from types import SimpleNamespace
import tempfile
import unittest
from unittest.mock import patch

import monitor


class Monitor(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.state = Path(tmp.name) / "status.json"
        self.credential = Path(tmp.name) / "target"

    @patch("monitor.evaluate")
    @patch("monitor.os.statvfs")
    def test_independent_thresholds(self, statvfs, evaluate):
        root = SimpleNamespace(f_bavail=10, f_bfree=50, f_blocks=100, f_flag=0)
        statvfs.return_value = root
        volume = {"available_bytes": 25, "capacity_bytes": 100}
        evaluate.return_value = {"status": "ready", **volume, "private": "hidden"}
        self.assertEqual(monitor.observe(None, None), (["ready"], volume))
        root.f_bavail = 9
        volume["available_bytes"] = 24
        evaluate.return_value = {"status": "pressure", **volume}
        self.assertEqual(monitor.observe(None, None), (["pressure", "root"], volume))
        for problem in ("read_only", "missing_or_root", "wrong_filesystem"):
            evaluate.return_value = {"status": problem}
            self.assertEqual(monitor.observe(None, None), (["root", "unverified"], None))
        evaluate.side_effect = OSError
        self.assertEqual(monitor.observe(None, None), (["root", "unverified"], None))

    @patch("monitor.notify")
    def test_transitions_and_reminders(self, notify):
        for time, state, count in [
            (0, "ready", 1), (90000, "ready", 1), (90001, "pressure", 2),
            (90002, "pressure", 2), (90001 + monitor.REMINDER, "pressure", 3),
            (120000, "unverified", 4), (120001, "ready", 5),
        ]:
            monitor.report(self.state, self.credential, [state], time)
            self.assertEqual(notify.call_count, count)

    @patch("monitor.notify")
    def test_failed_send_retries(self, notify):
        notify.side_effect = [OSError(), None]
        with self.assertRaises(OSError):
            monitor.report(self.state, self.credential, ["pressure"], 30)
        self.assertFalse(self.state.exists())
        monitor.report(self.state, self.credential, ["pressure"], 31)
        self.assertEqual(notify.call_count, 2)

    @patch("monitor.http.client.HTTPSConnection")
    def test_fixed_endpoint_no_redirect(self, connect):
        for invalid in ("http://ntfy.sh/invalid", "https://ntfy.sh.example.org/" + "x" * 32,
                        "https://ntfy.sh/" + "x" * 32 + "?redirect=1"):
            self.credential.write_text(invalid)
            with self.assertRaises(ValueError):
                monitor.notify(self.credential, ["root"])
        connect.assert_not_called()
        self.credential.write_text("https://ntfy.sh/" + "x" * 32)
        client = connect.return_value
        client.getresponse.return_value.status = 302
        with self.assertRaises(OSError):
            monitor.notify(self.credential, ["root"])
        connect.assert_called_once_with("ntfy.sh", timeout=10)
        client.request.assert_called_once_with("POST", "/" + "x" * 32, monitor.MESSAGES["root"])
        client.close.assert_called_once()

    @patch("sys.stderr", new_callable=io.StringIO)
    @patch("sys.stdout", new_callable=io.StringIO)
    @patch("monitor.notify")
    @patch("monitor.evaluate")
    @patch("monitor.os.statvfs")
    def test_snapshot_is_independent_of_delivery(self, statvfs, evaluate, notify, stdout, stderr):
        directory = self.state.parent
        snapshot = directory / "disk.json"
        statvfs.return_value = SimpleNamespace(f_bavail=50, f_blocks=100, f_flag=0)
        volume = {"available_bytes": 40, "capacity_bytes": 100}
        evaluate.return_value = {"status": "ready", **volume, "path": "private"}
        env = {"STATE_DIRECTORY": str(directory), "CREDENTIALS_DIRECTORY": str(directory),
               "MEDIA_MOUNT": "/private", "MEDIA_UUID": "a" * 32}
        with patch.dict("os.environ", env), patch("sys.argv", ["monitor"]), patch("monitor.time.time") as clock:
            for now in (100, 400):
                clock.return_value = now
                self.assertEqual(monitor.main(), 0)
                self.assertEqual(snapshot.stat().st_mode & 0o777, 0o600)
                self.assertEqual(json.loads(snapshot.read_text()),
                                 {"format": 1, "observed_at": now, "findings": ["ready"], "media": volume})
            notify.assert_called_once()
            clock.return_value = 700
            evaluate.return_value = {"status": "wrong_filesystem"}
            notify.side_effect = OSError
            self.assertEqual(monitor.main(), 2)
            self.assertEqual(json.loads(snapshot.read_text()),
                             {"format": 1, "observed_at": 700, "findings": ["unverified"], "media": None})
            notify.side_effect = None
            with patch("monitor.write_snapshot", side_effect=OSError):
                self.assertEqual(monitor.main(), 2)
            self.assertEqual(notify.call_count, 3)
        for output in (stdout, stderr):
            self.assertNotIn("private", output.getvalue())
            self.assertNotIn("bytes", output.getvalue())
