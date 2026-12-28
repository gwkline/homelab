"""Build a private sender profile report from the cached Gmail history sweep."""

from __future__ import annotations

import argparse
import json
from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone
from itertools import groupby
from pathlib import Path
from statistics import median

from common import LABELS, data_dir, home, sender_email
from label_history import SKIP_LABELS, iter_threads, load_xmeta

EPOCH = datetime(1970, 1, 1, tzinfo=timezone.utc)
MILLISECOND = timedelta(milliseconds=1)
DEFAULT_THRESHOLDS = {
    "min_messages": 3,
    "respond_rate_min": 0.30,
    "archive_rate_min": 0.80,
    "mark_read_rate_min": 0.70,
}


def resolved_threads(mine, xmeta):
    for raw in iter_threads(mine):
        messages = list(raw.get("m", []))
        messages.extend(xmeta[mid] for mid in raw.get("x", []) if mid in xmeta)
        yield messages


def reply_latencies(messages):
    """Pair each sent row with the most recent strictly earlier incoming row."""
    latest_incoming = None
    latencies = {}
    ordered = sorted(
        (index for index, msg in enumerate(messages) if msg.get("d")),
        key=lambda index: messages[index]["d"],
    )
    for date, group in groupby(ordered, key=lambda index: messages[index]["d"]):
        first_incoming = None
        for index in group:
            labels = messages[index].get("L") or []
            if "SENT" in labels:
                if latest_incoming is not None:
                    latencies.setdefault(latest_incoming, date - messages[latest_incoming]["d"])
            elif first_incoming is None and not any(label in labels for label in SKIP_LABELS):
                first_incoming = index
        if first_incoming is not None:
            latest_incoming = first_incoming
    return latencies


def sender_row(sender, counts, latencies, thresholds):
    total = sum(counts.values())
    rates = {label: counts[label] / total for label in LABELS}
    derived_label = "review"
    if total >= thresholds["min_messages"]:
        derived_label = next(
            (label for label in LABELS
             if rates[label] >= thresholds[label.replace("-", "_") + "_rate_min"]),
            "review",
        )
    return {
        "sender": sender,
        "total_messages": total,
        "respond_count": counts["respond"],
        "archive_count": counts["archive"],
        "mark_read_count": counts["mark-read"],
        "unread_count": counts["unread"],
        "respond_rate": rates["respond"],
        "archive_rate": rates["archive"],
        "mark_read_rate": rates["mark-read"],
        "read_through_rate": (total - counts["unread"]) / total,
        "median_response_latency_s": round(median(latencies) / 1000, 1) if latencies else None,
        "derived_label": derived_label,
    }


def utc_text(value):
    return value.isoformat().replace("+00:00", "Z") if value is not None else None


def build_report(mine, window_days, cutoff, thresholds):
    xmeta = load_xmeta(mine)
    if cutoff is None:
        latest = max(
            (msg["d"] for thread in resolved_threads(mine, xmeta) for msg in thread if msg.get("d")),
            default=None,
        )
        cutoff = EPOCH + latest * MILLISECOND if latest is not None else None
    start = cutoff - timedelta(days=window_days) if cutoff is not None else None
    counts = defaultdict(Counter)
    latencies = defaultdict(list)
    if start is not None:
        start_ms = (start - EPOCH) / MILLISECOND
        cutoff_ms = (cutoff - EPOCH) / MILLISECOND
        for messages in resolved_threads(mine, xmeta):
            replies = reply_latencies(messages)
            for index, msg in enumerate(messages):
                date = msg.get("d")
                labels = msg.get("L") or []
                if not date or not start_ms <= date <= cutoff_ms:
                    continue
                if "SENT" in labels or any(label in labels for label in SKIP_LABELS):
                    continue
                sender = sender_email(msg.get("f") or "")
                if not sender:
                    continue
                if index in replies:
                    action = "respond"
                    latencies[sender].append(replies[index])
                elif "UNREAD" in labels:
                    action = "unread"
                else:
                    action = "mark-read" if "INBOX" in labels else "archive"
                counts[sender][action] += 1

    senders = [
        sender_row(sender, counts[sender], latencies[sender], thresholds)
        for sender in sorted(counts, key=lambda sender: (-sum(counts[sender].values()), sender))
    ]
    distribution = Counter(row["derived_label"] for row in senders)
    return {
        "schema_version": 1,
        "cutoff_utc": utc_text(cutoff),
        "window_start_utc": utc_text(start),
        "window_days": window_days,
        "thresholds": thresholds,
        "summary": {
            "total_senders": len(senders),
            "total_messages": sum(row["total_messages"] for row in senders),
            "derived_label_counts": {label: distribution[label] for label in (*LABELS, "review")},
        },
        "senders": senders,
    }


def markdown_sender(sender):
    return (sender.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
            .replace("|", "&#124;").replace("`", "&#96;").replace("\r", " ").replace("\n", " "))


def render_markdown(report):
    summary = report["summary"]
    lines = [
        "# Sender profiles",
        "",
        f"Window: {report['window_days']} days",
        f"({report['window_start_utc'] or 'unavailable'} through "
        f"{report['cutoff_utc'] or 'unavailable'}, inclusive).",
        f"{summary['total_senders']} senders; {summary['total_messages']} incoming messages.",
        "",
        "Read-through is the share not classified as unread. This is a proxy, not an open rate.",
        "",
        "## Derived label distribution",
        "",
        "| Label | Senders |",
        "| --- | ---: |",
        *(f"| {label} | {total} |" for label, total in summary["derived_label_counts"].items()),
    ]
    by_label = defaultdict(list)
    for row in report["senders"]:
        by_label[row["derived_label"]].append(row)
    for label in summary["derived_label_counts"]:
        lines.extend(["", f"## {label}", ""])
        if not by_label[label]:
            lines.append("No senders.")
            continue
        lines.extend([
            "| Sender | Messages | Archive rate | Respond rate | Median response (s) | Read-through |",
            "| --- | ---: | ---: | ---: | ---: | ---: |",
        ])
        for row in by_label[label]:
            latency = row["median_response_latency_s"]
            elapsed = f"{latency:.1f}" if latency is not None else "—"
            lines.append(
                f"| {markdown_sender(row['sender'])} | {row['total_messages']} | "
                f"{row['archive_rate']:.1%} | {row['respond_rate']:.1%} | "
                f"{elapsed} | {row['read_through_rate']:.1%} |"
            )
    return "\n".join(lines) + "\n"


def parse_cutoff(value):
    if value.endswith(("Z", "z")):
        value = value[:-1] + "+00:00"
    try:
        cutoff = datetime.fromisoformat(value)
    except ValueError:
        raise argparse.ArgumentTypeError("expected an ISO-8601 UTC date or timestamp") from None
    if cutoff.tzinfo is not None and cutoff.utcoffset() != timedelta(0):
        raise argparse.ArgumentTypeError("cutoff must be in UTC")
    return cutoff.replace(tzinfo=timezone.utc)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cutoff", type=parse_cutoff, help="UTC date (midnight) or timestamp")
    parser.add_argument("--window-days", type=int, default=365)
    parser.add_argument("--min-messages", type=int, default=DEFAULT_THRESHOLDS["min_messages"])
    for label in LABELS:
        key = label.replace("-", "_") + "_rate_min"
        parser.add_argument("--" + key.replace("_", "-"), type=float, default=DEFAULT_THRESHOLDS[key])
    parser.add_argument("--output-json", type=Path, default=data_dir() / "sender_profiles.json")
    parser.add_argument("--output-md", type=Path, default=home() / "eval" / "sender-profiles.md")
    args = parser.parse_args(argv)

    if args.window_days < 1 or args.min_messages < 1:
        parser.error("--window-days and --min-messages must be positive")
    thresholds = {key: getattr(args, key) for key in DEFAULT_THRESHOLDS}
    for key, value in thresholds.items():
        if key != "min_messages" and not 0 <= value <= 1:
            parser.error(f"--{key.replace('_', '-')} must be between 0 and 1")

    mine = home() / "mine"
    if not (mine / "threads_raw.jsonl").is_file():
        parser.error("no sweep data: run fetch/mine_history.py first")
    report = build_report(mine, args.window_days, args.cutoff, thresholds)
    for path, content in (
        (args.output_json, json.dumps(report, indent=2) + "\n"),
        (args.output_md, render_markdown(report)),
    ):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content, encoding="utf-8")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
