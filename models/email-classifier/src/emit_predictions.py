"""Emit per-row gate predictions for paired comparison.

Writes JSONL of {id, thread, d, era, y_true, y_pred, filter_archive} under
$EMAIL_CLASSIFIER_HOME/eval/predictions/. Never writes message text. Does
not modify data/gate_ids.json.

  python src/emit_predictions.py --gate v1 --from-eval-json artifacts/neural-eval-v4.json
  python src/emit_predictions.py --gate v2 --bundle artifacts/model-v1.5-snapshot
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from common import data_dir, home, is_test, labeled_path

LABELED_INPUT = None


def labeled_input_path() -> Path:
    if LABELED_INPUT is not None:
        return Path(LABELED_INPUT)
    v3 = data_dir() / "labeled_v3.jsonl"
    if v3.exists():
        return v3
    return labeled_path()

LEGACY_MAP = {"respond": "reply", "archive": "not-needed", "mark-read": "not-needed"}
V2_LABELS = {"reply", "wait_for_gavin", "archive", "unsubscribe", "not-needed"}


def map_label(label: str, legacy: bool = False) -> str:
    if not legacy and label in V2_LABELS:
        return label
    if label in LEGACY_MAP:
        return LEGACY_MAP[label]
    if label in V2_LABELS:
        return label
    raise SystemExit(f"unknown label {label}")

ERA_PRE_2025_MS = 1735689600000  # 2025-01-01T00:00:00Z
ERA_CUTOFF_MS = 1789435200000  # 2026-09-15T00:00:00Z


def era_of(ms: int) -> str:
    if ms < ERA_PRE_2025_MS:
        return "pre-2025"
    if ms < ERA_CUTOFF_MS:
        return "2025-to-2026-09-14"
    return "from-2026-09-15"


def sender_key(from_: str) -> str:
    if "<" in from_ and ">" in from_:
        return from_.rsplit("<", 1)[1].split(">", 1)[0].strip().lower()
    return from_.strip().lower()


def load_filters(path: Path | None) -> dict:
    if path is None or not path.exists():
        return {"senders": [], "patterns": []}
    raw = json.loads(path.read_text(encoding="utf-8"))
    if isinstance(raw, list):
        return {"senders": [str(x) for x in raw], "patterns": []}
    return {
        "senders": [str(x) for x in raw.get("senders", [])],
        "patterns": [str(x) for x in raw.get("patterns", [])],
    }


def filter_archive(row: dict, filters: dict) -> bool:
    label = row.get("label") or row.get("y_true")
    if label not in ("archive", "not-needed", "unsubscribe"):
        return False
    hay = f"{row.get('from', '')} {sender_key(row.get('from', ''))}".lower()
    return any(s.lower() in hay for s in filters["senders"]) or any(
        p.lower() in hay for p in filters["patterns"]
    )


def load_jsonl(path: Path) -> list[dict]:
    rows = []
    with path.open(encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if line:
                rows.append(json.loads(line))
    return rows


def gate_rows(gate: str) -> list[dict]:
    if gate == "v2":
        frozen = data_dir() / "gate_v2_frozen.jsonl"
        rows = load_jsonl(frozen)
        slices = data_dir() / "gate_v2_slices"
        if slices.exists():
            for path in sorted(slices.glob("*.jsonl")):
                rows.extend(load_jsonl(path))
        labeled_file = labeled_input_path()
        labeled = {r["id"]: r for r in load_jsonl(labeled_file)} if labeled_file.exists() else {}
        out = []
        for row in rows:
            extra = labeled.get(row["id"], {})
            if row.get("label_source") == "pending":
                raise SystemExit(f"gate v2 row {row['id']} is still pending hand labels")
            out.append({
                "id": row["id"],
                "t": row.get("thread") or extra.get("t") or row["id"],
                "d": int(row.get("d") or extra.get("d") or 0),
                "label": map_label(row["label"]),
                "from": row.get("from") or extra.get("from", ""),
                "subject": row.get("subject") or extra.get("subject", ""),
                "snippet": row.get("snippet") or extra.get("snippet", ""),
                "filter_handled": bool(
                    row.get("filter_handled")
                    or row.get("filter_archive")
                    or extra.get("filter_handled")
                ),
                "govdash": bool(row.get("govdash") or extra.get("govdash")),
            })
        return out

    with open(data_dir() / "gate_ids.json", encoding="utf-8") as fh:
        gate_ids = set(json.load(fh)["ids"])
    rows = load_jsonl(labeled_path())
    out = []
    for row in sorted(
        [r for r in rows if is_test(r) and r["id"] in gate_ids],
        key=lambda r: r["d"],
    ):
        mapped = dict(row)
        mapped["legacy_truth"] = True
        mapped["label"] = map_label(row["label"], legacy=True)
        out.append(mapped)
    return out


def preds_from_eval_json(path: Path, rows: list[dict]) -> tuple[list[str], list[float] | None]:
    with path.open(encoding="utf-8") as fh:
        pred = json.load(fh)
    by_id = dict(zip(pred.get("ids", []), pred["y_pred"]))
    missing = [r["id"] for r in rows if r["id"] not in by_id]
    if missing:
        listed = ", ".join(missing)
        raise SystemExit(f"{path} is missing {len(missing)} gate ids: {listed}")
    scores = None
    raw_scores = pred.get("p_needs_gavin", pred.get("p_respond"))
    if isinstance(raw_scores, list) and len(raw_scores) == len(pred.get("ids", [])):
        by_score = dict(zip(pred.get("ids", []), raw_scores))
        scores = [float(by_score[r["id"]]) for r in rows]
    return [by_id[r["id"]] for r in rows], scores


def preds_from_bundle(bundle_dir: Path, rows: list[dict]) -> list[str]:
    import joblib
    import numpy as np
    from sentence_transformers import SentenceTransformer

    from common import compose_text, embedding_model_path, numeric_features

    bundle = joblib.load(bundle_dir / "model.joblib")
    emb = bundle_dir / "embedding-model"
    encoder = SentenceTransformer(str(emb if emb.exists() else embedding_model_path()))
    X = encoder.encode(
        [compose_text(r["from"], r["subject"], r["snippet"]) for r in rows],
        batch_size=64,
        normalize_embeddings=True,
        show_progress_bar=False,
    )
    if bundle.get("feature_version"):
        feats = [
            numeric_features(
                r, bundle["sender_priors"], bundle["global_rate"], bundle["sender_seen"]
            )
            for r in rows
        ]
        X = np.hstack([X, np.asarray(feats, dtype=np.float32)])
    preds = list(bundle["clf"].predict(X))
    scores = None
    if hasattr(bundle["clf"], "predict_proba"):
        proba = bundle["clf"].predict_proba(X)
        classes = [map_label(str(label)) for label in bundle["clf"].classes_]
        need = [i for i, label in enumerate(classes) if label in ("reply", "wait_for_gavin")]
        scores = [float(sum(row[i] for i in need)) for row in proba]
    return preds, scores


def legacy_predictions(preds: list[str]) -> bool:
    return any(pred in ("respond", "mark-read") for pred in preds)


def emit(
    rows: list[dict],
    y_pred: list[str],
    filters: dict,
    out: Path,
    legacy: bool | None = None,
    scores: list[float] | None = None,
) -> None:
    if len(rows) != len(y_pred):
        raise SystemExit("prediction count does not match gate rows")
    out.parent.mkdir(parents=True, exist_ok=True)
    with out.open("w", encoding="utf-8") as fh:
        use_legacy = legacy_predictions(y_pred) if legacy is None else legacy
        for index, (row, pred) in enumerate(zip(rows, y_pred)):
            pred = map_label(pred, legacy=use_legacy)
            handled = row.get("filter_handled")
            if handled is None:
                handled = bool(row.get("filter_archive")) or filter_archive(
                    {**row, "label": "archive"}, filters
                )
            fh.write(json.dumps({
                "id": row["id"],
                "thread": row.get("t") or row["id"],
                "d": int(row.get("d") or 0),
                "era": era_of(int(row.get("d") or 0)),
                "y_true": map_label(row["label"], legacy=row["label"] in ("respond", "mark-read") or row.get("legacy_truth") is True),
                "y_pred": pred,
                "filter_handled": bool(handled),
                "govdash": bool(row.get("govdash")),
                **(
                    {"p_needs_gavin": scores[index]}
                    if scores is not None
                    else {}
                ),
            }) + "\n")


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--gate", choices=("v1", "v2"), default="v1")
    parser.add_argument("--from-eval-json")
    parser.add_argument("--bundle")
    parser.add_argument("--filters")
    parser.add_argument("--out")
    parser.add_argument("--name", default="candidate")
    parser.add_argument("--labeled")
    args = parser.parse_args()
    global LABELED_INPUT
    if args.labeled:
        LABELED_INPUT = args.labeled
    if bool(args.from_eval_json) == bool(args.bundle):
        raise SystemExit("pass exactly one of --from-eval-json or --bundle")

    rows = gate_rows(args.gate)
    if not rows:
        raise SystemExit("gate is empty")
    filters = load_filters(Path(args.filters) if args.filters else data_dir() / "filter_senders.json")
    scores = None
    if args.from_eval_json:
        y_pred, scores = preds_from_eval_json(Path(args.from_eval_json), rows)
    else:
        y_pred, scores = preds_from_bundle(Path(args.bundle), rows)
    out = Path(args.out) if args.out else home() / "eval" / "predictions" / f"{args.name}-{args.gate}.jsonl"
    emit(
        rows,
        y_pred,
        filters,
        out,
        legacy=args.gate == "v1" or legacy_predictions(y_pred),
        scores=scores,
    )
    print(f"wrote {out} ({len(rows)} rows)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
