"""Synthetic fixtures only. Run with unittest discovery in this directory."""

import tempfile
import unittest
from datetime import datetime
from pathlib import Path

import build_pairs as pairs


class PairTests(unittest.TestCase):
    def test_immediate_turn(self):
        record = {
            "id": "sample",
            "subject": "Re: Picnic",
            "body": (
                "Count me in!\r\nThanks,\r\nGavin\r\n\r\n"
                "On Tuesday, Sam <sam@example.org>\r\nwrote:\r\n"
                "> Are you coming?\r\n> -- \r\n> Sam\r\n"
                "> On Monday, Lee wrote:\r\n>> Old message"
            ),
        }
        self.assertEqual(
            list(pairs.emails([record], set(), set())),
            [("email", "Are you coming?", "Count me in!", "picnic")],
        )
        for change in (
            {"to": "me@govdash.example"},
            {"subject": "Re: Automatic reply"},
            {"body": record["body"] + " GovDash"},
            {"body": "No quote"},
            {"body": record["body"].replace("Sam", "Gavin Kline")},
        ):
            self.assertFalse(list(pairs.emails([record | change], set(), set())))
        self.assertFalse(list(pairs.emails([record], {"sample"}, set())))
        self.assertFalse(list(pairs.emails([record], set(), {"picnic"})))

    def test_text_adjacency(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "chat" / "month.md"
            path.parent.mkdir()
            path.write_text(
                "- **2026-01-01 10:00** Friend: Are we on for dinner?\n"
                "- **2026-01-01 10:01** Gavin: +XAbsolutely!\n"
                "- **2026-01-01 10:02** Gavin: A second message\n"
                "- **2026-01-01 11:00** Friend: How about tomorrow?\n"
                "- **2026-01-01 15:00** Gavin: Too far apart\n"
            )
            self.assertEqual(
                list(pairs.texts(Path(tmp), datetime(2026, 1, 1))),
                [("text", "Are we on for dinner?", "Absolutely!", "")],
            )

    def test_split(self):
        items = [
            (ch, f"question {ch} {n:03}", f"answer {ch} {n:03}", "")
            for ch in ("email", "text")
            for n in range(55)
        ]
        args = ({"answer email 000"}, "earlier quote: question text 001 here")
        train, blind = pairs.split(items * 2, *args)
        self.assertEqual((train, blind), pairs.split(reversed(items), *args))
        self.assertEqual(len(train), 9)
        self.assertEqual(sum(r["channel"] == "email" for r in blind), 50)
        self.assertEqual(len(blind), 100)
        self.assertNotIn("answer email 000", pairs.encode(train + blind).decode())
        self.assertNotIn("question text 001", pairs.encode(blind).decode())
        with self.assertRaises(SystemExit):
            pairs.split(items[:60], *args)
