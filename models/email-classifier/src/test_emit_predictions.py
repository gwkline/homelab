import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from emit_predictions import emit, era_of, gate_rows, main, map_label, preds_from_eval_json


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
            preds, _scores = preds_from_eval_json(eval_json, rows)
            emit(rows, preds, {"senders": ["news@example.test"], "patterns": []}, out)
        written = [json.loads(line) for line in out.read_text(encoding="utf-8").splitlines()]
        self.assertEqual([row["id"] for row in written], ["row-a", "row-b"])
        self.assertEqual(written[0]["y_true"], "reply")
        self.assertEqual(written[0]["y_pred"], "reply")
        self.assertEqual(written[1]["y_pred"], "not-needed")
        self.assertEqual(written[0]["era"], "from-2026-09-15")
        self.assertEqual(written[1]["era"], "from-2026-09-15")
        self.assertTrue(written[1]["filter_handled"])
        blob = out.read_text(encoding="utf-8")
        self.assertNotIn("SECRET", blob)
        self.assertNotIn("example.test", blob)

    def test_v2_archive_prediction_stays_archive(self):
        self.assertEqual(map_label("archive", legacy=False), "archive")
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        root = Path(folder.name)
        rows = [{
            "id": "row-v2", "t": "th-v2", "d": 1789435200000, "label": "archive",
            "from": "A <a@example.test>", "subject": "Hello", "snippet": "Body",
        }]
        out = root / "preds.jsonl"
        emit(rows, ["archive"], {"senders": [], "patterns": []}, out, legacy=False)
        written = json.loads(out.read_text(encoding="utf-8").splitlines()[0])
        self.assertEqual(written["y_pred"], "archive")
        self.assertEqual(written["y_true"], "archive")

    def test_main_keeps_v2_archive_and_maps_v1_archive(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        root = Path(folder.name)
        data = root / "data"
        data.mkdir()
        (data / "gate_v2_frozen.jsonl").write_text(json.dumps({
            "id": "row-v2", "thread": "th-v2", "d": 1789435200000, "label": "archive",
            "label_source": "hand",
        }) + "\n", encoding="utf-8")
        (data / "gate_ids.json").write_text(json.dumps({"ids": ["row-v1"]}), encoding="utf-8")
        (data / "labeled.jsonl").write_text(
            json.dumps({
                "id": "row-v2", "t": "th-v2", "d": 1789435200000, "label": "archive",
                "from": "A <a@example.test>", "subject": "Hello", "snippet": "Body",
            }) + "\n" + json.dumps({
                "id": "row-v1", "t": "th-v1", "d": 1789435200000, "label": "archive",
                "from": "B <b@example.test>", "subject": "Hello", "snippet": "Body",
                "split": "test",
            }) + "\n",
            encoding="utf-8",
        )
        v2_eval = root / "v2.json"
        v2_eval.write_text(json.dumps({"ids": ["row-v2"], "y_pred": ["archive"]}), encoding="utf-8")
        v1_eval = root / "v1.json"
        v1_eval.write_text(json.dumps({"ids": ["row-v1"], "y_pred": ["archive"]}), encoding="utf-8")
        v2_out = root / "v2-preds.jsonl"
        v1_out = root / "v1-preds.jsonl"
        with patch("emit_predictions.data_dir", return_value=data), \
             patch("emit_predictions.labeled_path", return_value=data / "labeled.jsonl"), \
             patch("emit_predictions.home", return_value=root), \
             patch("sys.argv", ["emit_predictions.py", "--gate", "v2", "--from-eval-json", str(v2_eval), "--out", str(v2_out)]):
            self.assertEqual(main(), 0)
        with patch("emit_predictions.data_dir", return_value=data), \
             patch("emit_predictions.labeled_path", return_value=data / "labeled.jsonl"), \
             patch("emit_predictions.home", return_value=root), \
             patch("emit_predictions.is_test", return_value=True), \
             patch("sys.argv", ["emit_predictions.py", "--gate", "v1", "--from-eval-json", str(v1_eval), "--out", str(v1_out)]):
            self.assertEqual(main(), 0)
        v2_written = json.loads(v2_out.read_text(encoding="utf-8").splitlines()[0])
        v1_written = json.loads(v1_out.read_text(encoding="utf-8").splitlines()[0])
        self.assertEqual(v2_written["y_pred"], "archive")
        self.assertEqual(v1_written["y_pred"], "not-needed")

    def test_v2_gate_rows_carry_subject_and_snippet(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        root = Path(folder.name)
        data = root / "data"
        data.mkdir()
        (data / "gate_v2_frozen.jsonl").write_text(json.dumps({
            "id": "row-v2", "thread": "th-v2", "d": 1789435200000, "label": "archive",
            "label_source": "hand", "from": "A <a@example.test>",
            "subject": "Need this", "snippet": "Please read",
        }) + "\n", encoding="utf-8")
        (data / "labeled.jsonl").write_text("", encoding="utf-8")
        with patch("emit_predictions.data_dir", return_value=data), \
             patch("emit_predictions.labeled_path", return_value=data / "labeled.jsonl"):
            rows = gate_rows("v2")
        self.assertEqual(rows[0]["from"], "A <a@example.test>")
        self.assertEqual(rows[0]["subject"], "Need this")
        self.assertEqual(rows[0]["snippet"], "Please read")

    def test_v2_text_falls_back_to_labeled_v3_not_labeled_jsonl(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        root = Path(folder.name)
        data = root / "data"
        data.mkdir()
        (data / "gate_v2_frozen.jsonl").write_text(json.dumps({
            "id": "row-v2", "thread": "th-v2", "d": 1789435200000, "label": "archive",
            "label_source": "hand",
        }) + "\n", encoding="utf-8")
        (data / "labeled.jsonl").write_text("", encoding="utf-8")
        (data / "labeled_v3.jsonl").write_text(json.dumps({
            "id": "row-v2", "t": "th-v2", "d": 1789435200000, "label": "archive",
            "from": "A <a@example.test>", "subject": "From v3", "snippet": "Body v3",
        }) + "\n", encoding="utf-8")
        with patch("emit_predictions.data_dir", return_value=data), \
             patch("emit_predictions.labeled_path", return_value=data / "labeled.jsonl"):
            rows = gate_rows("v2")
        self.assertEqual(rows[0]["subject"], "From v3")
        self.assertEqual(rows[0]["snippet"], "Body v3")

    def test_missing_eval_ids_are_listed(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        root = Path(folder.name)
        eval_json = root / "eval.json"
        eval_json.write_text(json.dumps({"ids": ["row-a"], "y_pred": ["archive"]}), encoding="utf-8")
        rows = [{"id": "row-a"}, {"id": "row-missing"}]
        with self.assertRaises(SystemExit) as raised:
            preds_from_eval_json(eval_json, rows)
        self.assertIn("row-missing", str(raised.exception))

    def test_v2_pending_rows_are_refused(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        root = Path(folder.name)
        data = root / "data"
        data.mkdir()
        (data / "gate_v2_frozen.jsonl").write_text(json.dumps({
            "id": "row-p", "thread": "th-p", "d": 1789435200000, "label": "archive",
            "label_source": "pending",
        }) + "\n", encoding="utf-8")
        (data / "labeled.jsonl").write_text("", encoding="utf-8")
        with patch("emit_predictions.data_dir", return_value=data), \
             patch("emit_predictions.labeled_path", return_value=data / "labeled.jsonl"):
            with self.assertRaises(SystemExit):
                gate_rows("v2")


if __name__ == "__main__":
    unittest.main()
