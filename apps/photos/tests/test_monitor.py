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
        evaluate.return_value = {"status": "ready"}
        self.assertEqual(monitor.observe(None, None), ["ready"])
        root.f_bavail = 9
        evaluate.return_value = {"status": "pressure"}
        self.assertEqual(monitor.observe(None, None), ["pressure", "root"])
        for problem in ("read_only", "missing_or_root", "wrong_filesystem"):
            evaluate.return_value = {"status": problem}
            self.assertEqual(monitor.observe(None, None), ["root", "unverified"])
        evaluate.side_effect = OSError
        self.assertEqual(monitor.observe(None, None), ["root", "unverified"])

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
