"""Score the fused neural v4 model on a frozen gate and write eval JSON.

artifacts/neural-eval-v4.json covers data/gate_ids.json only. Gate v2 needs
a fresh file whose ids match the frozen gate rows.

  .venv-mlx/bin/python src/eval_neural_v4_gate.py --gate v2 \\
    --out "$EMAIL_CLASSIFIER_HOME/artifacts/neural-eval-v4-v2.json"
"""

from __future__ import annotations

import argparse
import json
import math
import sys
from pathlib import Path

from emit_predictions import gate_rows
from train_neural_v4 import LABELS, PROMPT, fused_path


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--gate", choices=("v1", "v2"), default="v2")
    parser.add_argument("--out", required=True)
    parser.add_argument("--threshold", type=float)
    args = parser.parse_args()

    rows = gate_rows(args.gate)
    if not rows:
        raise SystemExit("gate is empty")
    missing_text = [row["id"] for row in rows if not row.get("subject") and not row.get("snippet")]
    if missing_text:
        raise SystemExit(
            "gate rows are missing subject and snippet: " + ", ".join(missing_text)
        )

    import mlx.core as mx
    import numpy as np
    from mlx_lm import load
    from transformers import AutoTokenizer

    model, _tok = load(str(fused_path()))
    tok = AutoTokenizer.from_pretrained(str(fused_path()))

    def prompt_for(row: dict) -> str:
        messages = [{
            "role": "user",
            "content": PROMPT.format(
                f=row.get("from", ""),
                s=row.get("subject", ""),
                n=row.get("snippet", ""),
            ),
        }]
        return tok.apply_chat_template(
            messages, add_generation_prompt=True, tokenize=False
        )

    def label_scores(row: dict) -> dict:
        text = prompt_for(row)
        ids_prompt = tok.encode(text, add_special_tokens=False)
        scores = {}
        for label in LABELS:
            ids_label = tok.encode(label, add_special_tokens=False)
            ids = mx.array([ids_prompt + ids_label])
            logits = model(ids)
            arr = np.asarray(logits[0].astype(mx.float32))
            peak = arr.max(axis=-1, keepdims=True)
            logprobs = arr - peak - np.log(np.exp(arr - peak).sum(axis=-1, keepdims=True))
            total = 0.0
            for k, token in enumerate(ids_label):
                total += float(logprobs[len(ids_prompt) + k - 1, token])
            scores[label] = total
        return scores

    threshold = args.threshold
    if threshold is None:
        prior = Path(fused_path()).parent / "neural-eval-v4.json"
        if prior.exists():
            threshold = float(json.loads(prior.read_text(encoding="utf-8"))["threshold"])
        else:
            raise SystemExit("pass --threshold or keep artifacts/neural-eval-v4.json for the saved threshold")

    y_pred = []
    p_respond = []
    for row in rows:
        scores = label_scores(row)
        peak = max(scores.values())
        exps = {label: math.exp(value - peak) for label, value in scores.items()}
        total = sum(exps.values())
        p_resp = exps["respond"] / total
        rest = max((label for label in LABELS if label != "respond"), key=lambda label: scores[label])
        y_pred.append("respond" if p_resp >= threshold else rest)
        p_respond.append(round(p_resp, 6))

    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps({
        "ids": [row["id"] for row in rows],
        "p_respond": p_respond,
        "threshold": threshold,
        "y_pred": y_pred,
    }) + "\n", encoding="utf-8")
    print(f"wrote {out} ({len(rows)} gate predictions)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
