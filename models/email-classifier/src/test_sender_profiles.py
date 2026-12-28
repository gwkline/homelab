import io
import json
import os
import tempfile
import unittest
from contextlib import redirect_stderr
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch

from sender_profiles import main, parse_cutoff


def timestamp(value):
    return int(datetime.fromisoformat(value).replace(tzinfo=timezone.utc).timestamp() * 1000)


BASE = timestamp("2025-01-01")


def message(id_, date=BASE, labels=(), sender="Example <SENDER@example.test>"):
    return {
        "i": id_, "d": date, "L": list(labels), "f": sender,
        "s": "Private fixture subject", "n": "Private fixture snippet",
        "body": "Private fixture body",
    }


def thread(*messages, tails=()):
    return {"m": list(messages), "x": list(tails)}


def write_rows(path, rows):
    path.write_text("".join(json.dumps(row) + "\n" for row in rows), encoding="utf-8")


class SenderProfilesTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.home = Path(folder.name)
        self.mine = self.home / "mine"
        self.mine.mkdir()
        env = patch.dict(os.environ, {"EMAIL_CLASSIFIER_HOME": folder.name})
        env.start()
        self.addCleanup(env.stop)
        self.json_path = self.home / "data" / "sender_profiles.json"
        self.md_path = self.home / "eval" / "sender-profiles.md"

    def run_report(self, *args):
        self.assertEqual(main(list(args)), 0)
        return json.loads(self.json_path.read_text(encoding="utf-8"))

    def test_parse_cutoff_accepts_z_suffixes(self):
        expected = datetime(2025, 12, 31, 13, 14, 15, 123000, tzinfo=timezone.utc)
        for suffix in ("Z", "z"):
            with self.subTest(suffix=suffix):
                self.assertEqual(parse_cutoff("2025-12-31T13:14:15.123" + suffix), expected)

    def test_explicit_cutoff_and_default_window_include_both_edges(self):
        cutoff = timestamp("2025-12-31")
        lower = timestamp("2024-12-31")
        write_rows(self.mine / "threads_raw.jsonl", [
            thread(message("before", lower - 1, sender="before@example.test")),
            thread(message("lower", lower)),
            thread(message("upper", cutoff), message("reply", cutoff + 1800, ["SENT"])),
            thread(tails=["after"]),
        ])
        latest = timestamp("2026-01-01T00:00:01")
        write_rows(self.mine / "xmeta_raw.jsonl", [
            message("after", latest, sender="after@example.test"),
        ])
        report = self.run_report("--cutoff", "2025-12-31")
        self.assertEqual(report["window_days"], 365)
        self.assertEqual(report["window_start_utc"], "2024-12-31T00:00:00Z")
        self.assertEqual(report["cutoff_utc"], "2025-12-31T00:00:00Z")
        self.assertEqual(len(report["senders"]), 1)
        row, = report["senders"]
        self.assertEqual(row["total_messages"], 2)
        self.assertEqual(row["respond_count"], 1)
        self.assertEqual(row["median_response_latency_s"], 1.8)
        implicit = self.run_report()
        self.assertEqual(implicit["cutoff_utc"], "2026-01-01T00:00:01Z")
        self.assertEqual([row["sender"] for row in implicit["senders"]],
                         ["after@example.test", "sender@example.test"])
        narrowed = self.run_report("--window-days", "1", "--cutoff", "2026-01-01T00:00:01Z")
        self.assertEqual(narrowed["window_start_utc"], "2025-12-31T00:00:01Z")
        self.assertEqual(narrowed["summary"]["total_messages"], 1)

    def test_actions_and_read_through(self):
        write_rows(self.mine / "threads_raw.jsonl", [
            thread(message("respond", labels=["UNREAD", "INBOX"]),
                   message("reply", BASE + 1500, ["SENT"])),
            thread(message("archive")),
            thread(message("read", labels=["INBOX"])),
            thread(message("unread-inbox", labels=["UNREAD", "INBOX"])),
            thread(message("unread-out-of-inbox", labels=["UNREAD"])),
        ])
        report = self.run_report()
        self.assertEqual(report["schema_version"], 1)
        self.assertEqual(report["senders"], [{
            "sender": "sender@example.test", "total_messages": 5,
            "respond_count": 1, "archive_count": 1, "mark_read_count": 1, "unread_count": 2,
            "respond_rate": 0.2, "archive_rate": 0.2, "mark_read_rate": 0.2,
            "read_through_rate": 0.6, "median_response_latency_s": 1.5,
            "derived_label": "review",
        }])

    def test_latency_uses_first_strictly_later_reply_per_trigger(self):
        first = thread(
            message("late-reply", BASE + 9000, ["SENT"]),
            message("older", BASE - 9000, sender="older@example.test"),
            message("incoming", BASE),
            message("simultaneous", BASE, ["SENT"]),
            message("earliest", BASE + 1234, ["SENT"]),
        )
        second = thread(message("second"), message("second-reply", BASE + 3200, ["SENT"]))
        third = thread(message("third"), message("third-reply", BASE + 9050, ["SENT"]))
        for threads, expected in [([first], 1.2), ([first, second], 2.2),
                                  ([first, second, third], 3.2)]:
            with self.subTest(expected=expected):
                write_rows(self.mine / "threads_raw.jsonl", threads + [
                    thread(message("unanswered", sender="never@example.test")),
                ])
                rows = {row["sender"]: row for row in self.run_report()["senders"]}
                self.assertEqual(rows["sender@example.test"]["respond_count"], len(threads))
                self.assertEqual(rows["sender@example.test"]["median_response_latency_s"], expected)
                self.assertEqual(rows["older@example.test"]["median_response_latency_s"], 9.0)
                self.assertIsNone(rows["never@example.test"]["median_response_latency_s"])

    def test_skipped_incoming_rows_do_not_take_reply_credit(self):
        for label in ("DRAFT", "TRASH", "SPAM"):
            with self.subTest(label=label):
                write_rows(self.mine / "threads_raw.jsonl", [
                    thread(message("incoming"), message("skipped", BASE + 1000, [label]),
                           message("reply", BASE + 2500, ["SENT"])),
                ])
                row, = self.run_report()["senders"]
                self.assertEqual(row["total_messages"], 1)
                self.assertEqual(row["respond_count"], 1)
                self.assertEqual(row["median_response_latency_s"], 2.5)

    def test_tail_resolution_and_excluded_rows(self):
        write_rows(self.mine / "threads_raw.jsonl", [
            thread(message("incoming"), tails=["reply", "archive", "not-yet-fetched"]),
            *(thread(message(label, labels=[label])) for label in ["TRASH", "SPAM", "DRAFT", "SENT"]),
            thread(message("zero", 0)),
            thread({key: value for key, value in message("missing").items() if key != "d"}),
            thread(message("no-sender", sender=" ")),
        ])
        write_rows(self.mine / "xmeta_raw.jsonl", [
            message("reply", BASE + 1000, ["SENT"]),
            message("archive", BASE + 2000),
        ])
        row, = self.run_report()["senders"]
        self.assertEqual(row["total_messages"], 2)
        self.assertEqual(row["respond_count"], 1)
        self.assertEqual(row["archive_count"], 1)
        self.assertEqual(row["median_response_latency_s"], 1.0)

    def test_derived_labels_and_configurable_thresholds(self):
        fixtures = {
            "answer": [[], [], ["INBOX"]],
            "archive": [[], [], []],
            "read": [["INBOX"], ["INBOX"], ["INBOX"]],
            "short": [[], []],
        }
        threads = []
        for sender, actions in fixtures.items():
            for index, labels in enumerate(actions):
                incoming = message(f"{sender}-{index}", labels=labels, sender=f"{sender}@example.test")
                if sender == "answer" and index == 0:
                    threads.append(thread(incoming, message("answer-reply", BASE + 1000, ["SENT"])))
                else:
                    threads.append(thread(incoming))
        write_rows(self.mine / "threads_raw.jsonl", threads[::-1])
        report = self.run_report()
        self.assertEqual(
            [(row["sender"], row["derived_label"]) for row in report["senders"]],
            [("answer@example.test", "respond"), ("archive@example.test", "archive"),
             ("read@example.test", "mark-read"), ("short@example.test", "review")],
        )
        self.assertEqual(report["summary"]["derived_label_counts"],
                         {"respond": 1, "archive": 1, "mark-read": 1, "review": 1})
        self.assertEqual(report["thresholds"], {
            "min_messages": 3, "respond_rate_min": 0.30, "archive_rate_min": 0.80,
            "mark_read_rate_min": 0.70,
        })
        updated = self.run_report("--min-messages", "2", "--respond-rate-min", "0.34")
        self.assertEqual([row["derived_label"] for row in updated["senders"]],
                         ["review", "archive", "mark-read", "archive"])

    def test_private_artifact_outputs_are_deterministic(self):
        write_rows(self.mine / "threads_raw.jsonl", [thread(message("incoming"))])
        self.json_path = self.home / "custom" / "report.json"
        self.md_path = self.home / "custom" / "report.md"
        options = ["--output-json", str(self.json_path), "--output-md", str(self.md_path)]
        self.run_report(*options)
        first = [path.read_bytes() for path in (self.json_path, self.md_path)]
        self.run_report(*options)
        self.assertEqual(first, [path.read_bytes() for path in (self.json_path, self.md_path)])
        for content in first:
            self.assertIn(b"sender@example.test", content)
            self.assertNotIn(b"Private fixture", content)
            self.assertNotIn(b"Example <", content)
        self.assertIn(b"## Derived label distribution", first[1])
        self.assertIn(b"| sender@example.test | 1 | 100.0% | 0.0% |", first[1])

    def test_empty_sweep_generates_an_empty_report(self):
        write_rows(self.mine / "threads_raw.jsonl", [])
        report = self.run_report()
        self.assertIsNone(report["cutoff_utc"])
        self.assertIsNone(report["window_start_utc"])
        self.assertEqual(report["senders"], [])
        self.assertEqual(report["summary"]["total_messages"], 0)
        self.assertIn("No senders.", self.md_path.read_text(encoding="utf-8"))

    def test_missing_sweep_and_invalid_options_fail_without_writing(self):
        for args, diagnostic in [
            ([], "no sweep data"),
            (["--cutoff", "not-a-date"], "expected an ISO-8601 UTC date or timestamp"),
            (["--cutoff", "2025-01-01T01:00:00+01:00"], "cutoff must be in UTC"),
            (["--window-days", "0"], "must be positive"),
            (["--archive-rate-min", "1.5"], "must be between 0 and 1"),
        ]:
            with self.subTest(args=args), redirect_stderr(io.StringIO()) as stderr:
                with self.assertRaises(SystemExit) as exit_info:
                    main(args)
                self.assertEqual(exit_info.exception.code, 2)
                self.assertIn(diagnostic, stderr.getvalue())
        self.assertFalse(self.json_path.exists())
        self.assertFalse(self.md_path.exists())


if __name__ == "__main__":
    unittest.main()
