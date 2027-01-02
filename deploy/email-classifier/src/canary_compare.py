"""Compare held-out predictions against the offline FastAPI worker."""

import argparse
import importlib.util
import json
import os
import sys
from contextlib import redirect_stdout
from decimal import Decimal
from math import isfinite

from fastapi.testclient import TestClient


def load_app(path):
    os.environ["HF_HUB_OFFLINE"] = "1"
    os.environ["TRANSFORMERS_OFFLINE"] = "1"
    spec = importlib.util.spec_from_file_location("classifier_api", path)
    if spec is None or spec.loader is None:
        raise ValueError("expected a Python worker file")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.app


def probabilities(values):
    if not isinstance(values, dict) or not values or any(
        type(value) not in (int, float) or not 0 <= value <= 1
        for value in values.values()
    ):
        raise ValueError("expected a non-empty probability map")
    return {key: Decimal(str(value)) for key, value in values.items()}


def compare_row(client, line):
    row = json.loads(line)
    fields = ("from", "subject", "snippet", "label")
    if not isinstance(row, dict) or any(not isinstance(row.get(field), str) for field in fields):
        raise ValueError("expected string email fields and label")
    if not row["label"]:
        raise ValueError("expected a non-empty label")
    golden = probabilities(row["probabilities"]) if "probabilities" in row else None
    response = client.post("/predict", json={field: row[field] for field in fields[:-1]})
    response.raise_for_status()
    prediction = response.json()
    diff = None
    if golden is not None:
        actual = probabilities(prediction["probabilities"])
        if golden.keys() != actual.keys():
            raise ValueError("probability labels differ")
        diff = max(abs(golden[key] - actual[key]) for key in golden)
    return prediction["label"] == row["label"], diff


def compare(args, report):
    tolerance = Decimal(str(args.max_prob_diff))
    with TestClient(load_app(args.api)) as client:
        ready = client.get("/readyz")
        ready.raise_for_status()
        status = ready.json()
        report["model_version"] = status["model_version"]
        report["neural"] = status["neural"]
        for number, line in enumerate(args.golden, 1):
            if not line.strip():
                continue
            report["total"] += 1
            try:
                label_matches, diff = compare_row(client, line)
            except Exception as exc:
                print(f"Canary row {number} failed ({type(exc).__name__})", file=sys.stderr)
                continue
            if diff is not None:
                report["max_prob_diff"] = max(report["max_prob_diff"], float(diff))
            if label_matches and (diff is None or diff <= tolerance):
                report["matched"] += 1
    return status["ok"] and (report["neural"] or not args.require_neural)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--api", required=True, help="Path to the FastAPI worker's main.py")
    parser.add_argument("--golden", type=argparse.FileType("r", encoding="utf-8"), default="-")
    parser.add_argument("--max-prob-diff", type=float, default=0.01)
    parser.add_argument("--require-neural", action="store_true")
    args = parser.parse_args()
    if not isfinite(args.max_prob_diff) or args.max_prob_diff < 0:
        parser.error("--max-prob-diff must be finite and nonnegative")

    report = {
        "total": 0,
        "matched": 0,
        "mismatches": 0,
        "max_prob_diff": 0.0,
        "model_version": None,
        "neural": False,
        "ok": False,
    }
    try:
        with redirect_stdout(sys.stderr):
            ready = compare(args, report)
        report["ok"] = ready and report["total"] > 0 and report["matched"] == report["total"]
    except Exception as exc:
        print(f"Canary failed ({type(exc).__name__})", file=sys.stderr)
    finally:
        if args.golden is not sys.stdin:
            args.golden.close()
    report["mismatches"] = report["total"] - report["matched"]
    print(json.dumps(report))
    return 0 if report["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
