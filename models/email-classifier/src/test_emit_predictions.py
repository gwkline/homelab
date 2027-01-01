import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from emit_predictions import emit, era_of, gate_rows, preds_from_eval_json


class EmitPredictionsTest(unittest.TestCase):
    def test_era_boundaries(self):
        self.assertEqual(era_of(1735689599999), "pre-2025")
        self.assertEqual(era_of(1735689600000), "2025-to-2026-09-14")
        self.assertEqual(era_of(1789435199999), "2025-to-2026-09-14")
        self.assertEqual(era_of(1789435200000), "from-2026-09-15")

    def test_join_eval_json_writes_no_message_text(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        root = Path(folder.name)
        data = root / "data"
        data.mkdir()
        (data / "gate_ids.json").write_text(json.dumps({"ids": ["row-a", "row-b"]}), encoding="utf-8")
        labeled = [
            {"id": "row-a", "t": "th-1", "d": 1789435200000, "label": "respond",
             "from": "A <a@example.test>", "subject": "SECRET", "snippet": "SECRET"},
            {"id": "row-b", "t": "th-2", "d": 1789435200000, "label": "archive",
             "from": "News <news@example.test>", "subject": "SECRET", "snippet": "SECRET"},
            {"id": "row-c", "t": "th-3", "d": 1789435200000, "label": "archive",
             "from": "C <c@example.test>", "subject": "SECRET", "snippet": "SECRET"},
        ]
        (data / "labeled.jsonl").write_text(
            "".join(json.dumps(row) + "\n" for row in labeled), encoding="utf-8"
        )
        eval_json = root / "eval.json"
        eval_json.write_text(json.dumps({
            "ids": ["row-a", "row-b"],
            "y_pred": ["respond", "archive"],
        }), encoding="utf-8")
        out = root / "preds.jsonl"
        with patch("emit_predictions.data_dir", return_value=data), \
             patch("emit_predictions.labeled_path", return_value=data / "labeled.jsonl"):
            rows = gate_rows("v1")
            preds = preds_from_eval_json(eval_json, rows)
            emit(rows, preds, {"senders": ["news@example.test"], "patterns": []}, out)
        written = [json.loads(line) for line in out.read_text(encoding="utf-8").splitlines()]
        self.assertEqual([row["id"] for row in written], ["row-a", "row-b"])
        self.assertEqual(written[0]["y_true"], "reply")
        self.assertEqual(written[0]["y_pred"], "reply")
        self.assertEqual(written[1]["y_pred"], "not-needed")
        self.assertEqual(written[0]["era"], "from-2026-09-15")
        self.assertEqual(written[1]["era"], "from-2026-09-15")
        self.assertTrue(written[1]["filter_archive"])
        self.assertTrue(written[1]["filter_handled"])
        blob = out.read_text(encoding="utf-8")
        self.assertNotIn("SECRET", blob)
        self.assertNotIn("example.test", blob)


if __name__ == "__main__":
    unittest.main()
