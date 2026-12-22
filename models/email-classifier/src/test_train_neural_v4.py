import io
import json
import os
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import patch

from common import TEST_CUTOFF_MS
from train_neural_v4 import chat, prep


def email(id_, label, snippet, date=0):
    return {
        "id": id_, "label": label, "snippet": snippet, "d": date,
        "from": "fixture@example.test", "subject": "Fixture subject",
    }


def write_rows(path, rows):
    path.write_text("".join(json.dumps(row) + "\n" for row in rows), encoding="utf-8")


class ConsoleFeedbackPrepTest(unittest.TestCase):
    def test_feedback_never_adds_eval_text_to_fitting_rows(self):
        validation = email("valid", "archive", "Validation\nbody")
        frozen_validation = email("frozen", "archive", "Frozen validation")
        held_out = email("test", "archive", "Held out", TEST_CUTOFF_MS)
        novel = email("new", "mark-read", "New feedback")
        with tempfile.TemporaryDirectory() as folder:
            home = Path(folder)
            (home / "data").mkdir()
            (home / "mine").mkdir()
            pool = home / "data" / "train-pool.jsonl"
            feedback = home / "data" / "console-feedback.jsonl"
            (home / "mine" / "val_ids_v4.json").write_text(
                json.dumps({"ids": ["frozen"]}), encoding="utf-8"
            )
            write_rows(pool, [
                validation, frozen_validation,
                email("respond", "respond", "Respond fixture"),
                email("read", "mark-read", "Mark read fixture"),
            ])
            write_rows(home / "data" / "labeled.jsonl", [held_out])
            write_rows(feedback, [
                {**validation, "label": "respond", "snippet": "Validation\r\nbody "},
                {**frozen_validation, "label": "respond"},
                {**held_out, "label": "respond"},
                {**novel, "label": "respond"},
                novel,
            ])
            with patch.dict(os.environ, {
                "EMAIL_CLASSIFIER_HOME": str(home),
                "EMAIL_CLASSIFIER_TRAIN": str(pool),
                "EMAIL_CLASSIFIER_FEEDBACK": str(feedback),
            }), redirect_stdout(io.StringIO()):
                self.assertEqual(prep(), 0)
            out = home / "artifacts" / "neural-data-v4"
            train = [json.loads(line) for line in (out / "train.jsonl").read_text().splitlines()]
            valid = [json.loads(line) for line in (out / "valid.jsonl").read_text().splitlines()]
            self.assertEqual(train, [chat(novel)] * 8)
            self.assertIn(chat(validation), valid)


if __name__ == "__main__":
    unittest.main()
