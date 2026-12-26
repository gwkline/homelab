#!/usr/bin/env python3
"""Unit tests verifying gavin-review evals are strictly local/offline by default
and require explicit --allow-remote-judge opt-in before making any HTTP call.

Uses synthetic fixtures only; never touches real corpora or the network.
"""
import io
import json
import os
import sys
import tempfile
import unittest
import urllib.request
from pathlib import Path
from unittest import mock

EVALS_DIR = Path(__file__).resolve().parent.parent / "evals"
sys.path.insert(0, str(EVALS_DIR))

import eval as eval_mod  # noqa: E402
import judge as judge_mod  # noqa: E402


SYNTHETIC_HOLDOUT = [
    {
        "channel": "review",
        "prompt": "Synthetic PR diff for review fixture 1.",
        "real": "Synthetic exemplar review: enforce typed errors and least-privilege RBAC.",
        "source_id": "synthetic://review/1",
    },
    {
        "channel": "adr",
        "prompt": "Synthetic ADR context fixture 1.",
        "real": "Synthetic exemplar ADR decision: keep private data outside the public repo.",
        "source_id": "synthetic://adr/1",
    },
    {
        "channel": "commit",
        "prompt": "Synthetic commit diff fixture 1.",
        "real": "Synthetic exemplar commit rationale: pin digest and verify offline.",
        "source_id": "synthetic://commit/1",
    },
]


class _FakeResponse:
    def __init__(self, payload: dict):
        self._buf = io.BytesIO(json.dumps(payload).encode("utf-8"))

    def read(self, *args, **kwargs):
        return self._buf.read(*args, **kwargs)

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, tb):
        return False


class EvalPrivacyTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory(prefix="gavin-review-eval-test-")
        self.root = Path(self._tmp.name)
        (self.root / "evals").mkdir(parents=True, exist_ok=True)
        (self.root / "evals" / "holdout.jsonl").write_text(
            "\n".join(json.dumps(row) for row in SYNTHETIC_HOLDOUT) + "\n",
            encoding="utf-8",
        )
        # Plant a stray .judge_env file to verify eval.py NEVER reads persisted key files.
        (self.root / "config").mkdir(parents=True, exist_ok=True)
        (self.root / "config" / ".judge_env").write_text(
            "OPENCODE_GO_API_KEY=stray-file-key-must-be-ignored\n",
            encoding="utf-8",
        )

    def tearDown(self):
        self._tmp.cleanup()

    def _run_eval_with_mocks(self, argv, env_overrides, urlopen_mock):
        clean_env = {
            k: v for k, v in os.environ.items() if k != "OPENCODE_GO_API_KEY"
        }
        clean_env.update(env_overrides)
        with (
            mock.patch.dict(os.environ, clean_env, clear=True),
            mock.patch.object(eval_mod, "LOCAL", self.root),
            mock.patch.object(
                eval_mod, "load_model", return_value=(object(), object())
            ),
            mock.patch.object(
                eval_mod,
                "run_gen_pass",
                side_effect=lambda _m, _t, entries: [
                    {
                        "channel": e["channel"],
                        "prompt": e["prompt"],
                        "gen": f"Synthetic generated output for {e['channel']}.",
                        "real": e.get("real"),
                        "source_id": e.get("source_id"),
                    }
                    for e in entries
                ],
            ),
            mock.patch.object(
                eval_mod,
                "run_ppl_pass",
                return_value={"review": 2.1, "adr": 2.3, "commit": 2.2, "overall": 2.2},
            ),
            mock.patch.object(urllib.request, "urlopen", urlopen_mock),
        ):
            eval_mod.main(argv)

    def test_default_eval_makes_no_http_calls_even_when_api_key_present(self):
        urlopen_mock = mock.MagicMock(
            side_effect=AssertionError("HTTP call must not happen by default")
        )
        self._run_eval_with_mocks(
            ["--base-only", "--tag", "offline-default"],
            {"OPENCODE_GO_API_KEY": "synthetic-key-present-in-env"},
            urlopen_mock,
        )
        urlopen_mock.assert_not_called()
        results = json.loads(
            (self.root / "evals" / "results-offline-default" / "results.json").read_text(
                encoding="utf-8"
            )
        )
        self.assertFalse(results["remote_judge_enabled"])
        self.assertEqual(results["judge"], {})

    def test_opt_in_flag_fails_without_env_key_and_ignores_dot_judge_env_file(self):
        urlopen_mock = mock.MagicMock(
            side_effect=AssertionError("HTTP call must not happen without env key")
        )
        with self.assertRaises(SystemExit) as ctx:
            self._run_eval_with_mocks(
                ["--base-only", "--tag", "missing-key", "--allow-remote-judge"],
                {},
                urlopen_mock,
            )
        self.assertNotEqual(ctx.exception.code, 0)
        urlopen_mock.assert_not_called()

    def test_opt_in_flag_calls_remote_judge_only_when_explicitly_enabled(self):
        seen_requests = []

        def fake_urlopen(req, timeout=120):
            seen_requests.append((req.full_url, req.get_header("Authorization")))
            return _FakeResponse(
                {
                    "choices": [
                        {
                            "message": {
                                "content": '{"score": 4, "why": "Direct synthetic response"}'
                            }
                        }
                    ]
                }
            )

        urlopen_mock = mock.MagicMock(side_effect=fake_urlopen)
        self._run_eval_with_mocks(
            ["--base-only", "--tag", "opt-in", "--allow-remote-judge"],
            {"OPENCODE_GO_API_KEY": "synthetic-opt-in-key"},
            urlopen_mock,
        )
        self.assertEqual(len(seen_requests), len(SYNTHETIC_HOLDOUT))
        for url, auth in seen_requests:
            self.assertEqual(url, judge_mod.BASE_URL)
            self.assertEqual(auth, "Bearer synthetic-opt-in-key")
        results = json.loads(
            (self.root / "evals" / "results-opt-in" / "results.json").read_text(
                encoding="utf-8"
            )
        )
        self.assertTrue(results["remote_judge_enabled"])
        self.assertEqual(
            results["judge"], {"base": {"adr": 4, "commit": 4, "review": 4}}
        )


if __name__ == "__main__":
    unittest.main()
