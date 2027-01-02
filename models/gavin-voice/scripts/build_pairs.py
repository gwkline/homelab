#!/usr/bin/env python3
"""Build private reply pairs from personal Gmail Sent batches and chat.db transcripts."""

import hashlib
import json
import os
import re
import tempfile
from collections import Counter
from datetime import UTC, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import build_corpus as bc

ROOT = Path(bc.D).expanduser().resolve()
CHATS = Path.home() / "git-dev/personal-knowledge/imessage"
HEADER = re.compile(
    r"^[ \t]*On [^\n]+?(?:\n(?!>)[^\n]*?){0,3}?\s+wrote:[ \t]*$",
    re.IGNORECASE | re.MULTILINE,
)
BOUNDARY = re.compile(
    r"^\s*(?:>+|-{2,}\s*$|_{4,}|={4,}|-{3,}\s*(?:original|forwarded|reply)|"
    r"\*?from\*?:|sent from my |get outlook for |begin forwarded message:|"
    r"##- please type|on .{1,350} wrote:)",
    re.IGNORECASE | re.MULTILINE,
)
WORK = re.compile(r"gov[\s.-]*dash", re.IGNORECASE)
SKIP = re.compile(
    r"gov[\s.-]*dash|no[._-]?reply|do[ -]?not[ -]?reply|mailer-daemon|"
    r"auto(?:matic)?[ -]?(?:reply|response)|out of (?:the )?office|"
    r"automatically generated|automated|https?://|unsubscribe|delivery status notification|"
    r"verification code|one.time (?:code|password)|reply stop|recruiting@|careers@",
    re.IGNORECASE,
)
TURN = re.compile(r"^- \*\*(\d{4}-\d\d-\d\d \d\d:\d\d)\*\* ([^:]+): (.+)$")


def norm(value):
    return " ".join((value or "").casefold().split())


def topic(value):
    return re.sub(r"^(?:(?:re|fw|fwd)\s*:\s*)+", "", norm(value))


def clean(value):
    value = HEADER.split(value, 1)[0]
    value = re.split(
        r"(?im)^.*(?:@|\bwrote:|\b(?:mobile|cell|phone|fax):|\(?\d{3}\)?[-. ]\d{3}[-. ]\d{4})",
        value,
        maxsplit=1,
    )[0]
    value = BOUNDARY.split(value, 1)[0].strip()
    value = re.split(
        r"\n\s*\*[^\n]{1,40},\*\s*\n|\n{3,}(?=[A-Z][^\n]{1,30}\n)", value, maxsplit=1
    )[0]
    value = re.split(
        r"\n\s*(?:thanks(?: again)?|best(?: regards)?|regards|sincerely|"
        r"cheers|thank you)[,!.' ]*\n",
        value,
        maxsplit=1,
        flags=re.IGNORECASE,
    )[0]
    value = re.sub(r"\n\s*[-–—] ?[A-Z][a-z]+(?: [A-Z][a-z]+)?$", "", value)
    value = re.sub(r"\n\s*[A-Z][a-z]+(?: [A-Z][a-z]+)?\s*$", "", value.strip())
    return re.sub(
        r"\n\s*[-–—]?\s*Gavin(?: Kline)?\s*$", "", value, flags=re.IGNORECASE
    ).strip()


def rows(path):
    with path.open() as stream:
        for line in stream:
            yield json.loads(line)


def exclusions(root):
    seen, ids, topics, training, frozen = set(), set(), set(), set(), set()
    for required in ("data/train", "corpus/email", "corpus/texts", "evals/holdout"):
        if not (root / (required + ".jsonl")).is_file():
            raise SystemExit(f"Missing required input {required}")
    for pattern in (
        "*/train*",
        "*/valid*",
        "*/email*",
        "*/texts",
        "*/texts-*",
        "evals/holdout*",
    ):
        for path in root.glob(pattern + ".jsonl"):
            for row in rows(path):
                if "messages" in row:
                    training.update(norm(turn["content"]) for turn in row["messages"])
                if "body" in row:
                    ids.add(row["id"])
                    seen.update(
                        norm(clean(row.get(key) or "")) for key in ("body", "incoming")
                    )
                for key in ("body", "incoming", "real", "text", "prompt"):
                    if row.get(key):
                        seen.add(norm(row[key]))

                if path.name.startswith("holdout"):
                    frozen.update((norm(row["prompt"]), norm(row.get("real"))))
                if path.name.startswith("holdout") and row["channel"] == "email":
                    match = re.search(r'"([^"]+)"', row["prompt"])
                    topics.add(topic(row.get("subject") or (match[1] if match else "")))
    return (
        seen | training,
        ids,
        topics - {""},
        "\0".join(sorted(training)),
        frozen - {""},
    )


def emails(records, ids, topics):
    for record in records:
        subject = record.get("subject", "").strip()
        body = record.get("body", "").replace("\r\n", "\n")
        if (
            record["id"] in ids
            or not re.match(r"^re\s*:", subject, re.IGNORECASE)
            or WORK.search(body)
            or SKIP.search(subject + " " + record.get("to", ""))
            or topic(subject) in topics
            or bc.CAL_SUBJECT.match(topic(subject))
        ):
            continue
        header = HEADER.search(body)
        if not header or re.search(r"gwkline|gavin kline", header[0], re.IGNORECASE):
            continue
        reply = clean(body[: header.start()])
        quoted = re.sub(r"^> ?", "", body[header.end() :], flags=re.MULTILINE)
        # An older message can contain automated footer text unrelated to this turn.
        direct = BOUNDARY.split(HEADER.split(quoted, 1)[0], 1)[0]
        if SKIP.search(body[: header.end()]) or SKIP.search(direct):
            continue
        incoming = clean(direct)
        if not (6 <= len(incoming) <= 2000 and len(reply) >= 3):
            continue
        if not re.search("[a-z]", reply, re.IGNORECASE) or "@" in reply:
            continue
        yield "email", incoming, reply, topic(subject)


def texts(directory, cutoff):
    # The personal KB serializes chat.db in chronological, per-chat monthly files.
    for path in sorted(directory.glob("*/*.md")):
        if SKIP.search(path.parent.name):
            continue
        previous = None
        for line in path.read_text().splitlines():
            match = TURN.fullmatch(line)
            if not match:
                continue
            stamp, sender, raw = match.groups()
            now = datetime.fromisoformat(stamp)
            if now <= cutoff:
                continue
            value = bc.strip_artifact_prefix(raw)
            if (
                bc.text_is_garbage(value)
                or bc.TAPBACK.match(value)
                or SKIP.search(line)
                or re.search(r"\(non-text message\)|https?://|\ufffd|\ufffc", value)
                or not re.search("[a-z]", value, re.IGNORECASE)
            ):
                previous = None
                continue
            if sender != "Gavin":
                previous = (now, value)
                continue
            if previous:
                before, incoming = previous
                if (
                    timedelta() <= now - before <= timedelta(hours=2)
                    and 12 <= len(incoming) <= 240
                    and 8 <= len(value) < 800
                ):
                    yield "text", incoming, value, ""
            previous = None


def split(candidates, seen, training, frozen=()):
    holdout = "\0".join(frozen)

    # Stable sampling across export orders. A full turn can be buried in
    # a quoted training prompt even when the pair itself is new.
    def rank(item):
        return hashlib.sha256(repr(item).encode()).digest()

    available = []
    for channel, incoming, reply, subject in sorted(candidates, key=rank):
        keys = {norm(incoming), norm(reply)}
        prompt = f'Reply to this {channel}: "{incoming}"'
        if len(keys) != 2 or keys & seen or norm(prompt) in seen:
            continue
        if any(key in holdout for key in keys):
            continue
        if any(turn in key for turn in frozen if len(turn) >= 12 for key in keys):
            continue
        row = {"channel": channel, "prompt": prompt, "real": reply}
        available.append((subject, row, keys))

    train, blind = [], []
    reserved, subjects = set(), set()
    has_text = any(row["channel"] == "text" for _, row, _ in available)
    quotas = {"email": 50, "text": 50} if has_text else {"email": 100}
    for channel, quota in quotas.items():
        count = 0
        for subject, row, keys in available:
            if row["channel"] != channel or keys & reserved:
                continue
            if any(key in training for key in keys):
                continue
            blind.append(row)
            reserved.update(keys)
            if subject:
                subjects.add(subject)
            count += 1
            if count == quota:
                break
        if count != quota:
            raise SystemExit(f"Insufficient unseen {channel} pairs: {count}/{quota}")

    held_out = reserved.copy()
    for subject, row, keys in available:
        if subject in subjects or keys & reserved:
            continue
        if any(
            key in norm(row["prompt"]) or key in norm(row["real"]) for key in held_out
        ):
            continue
        train.append(row)
        reserved.update(keys)
    return train, blind


def encode(items):
    return "".join(json.dumps(row, ensure_ascii=False) + "\n" for row in items).encode()


def write(path, items):
    payload = encode(items)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as stream:
        stream.write(payload)
    os.replace(stream.name, path)
    print(
        path.name,
        len(items),
        Counter(r["channel"] for r in items),
        hashlib.sha256(path.read_bytes()).hexdigest(),
    )


def main():
    if any(
        (ROOT / name).resolve().is_relative_to(Path(__file__).resolve().parents[3])
        for name in ("data", "evals")
    ):
        raise SystemExit("Private data must be outside the repository")
    seen, ids, topics, training, frozen = exclusions(ROOT)
    candidates = list(emails(bc.parse_email_batches(), ids, topics))
    # Use only chat.db turns newer than the raw corpus, even if an old burst
    # was split differently. The KB renders timestamps at Eastern minute precision.
    last = max(row["date"] for row in rows(ROOT / "corpus/texts_raw.jsonl"))
    utc = bc.APPLE_EPOCH.replace(tzinfo=UTC) + timedelta(microseconds=last // 1000)
    cutoff = utc.astimezone(ZoneInfo("America/New_York")).replace(tzinfo=None)
    candidates.extend(texts(CHATS, cutoff))
    train, blind = split(candidates, seen, training, frozen)
    target = ROOT / "evals/blind-v1.jsonl"
    if target.exists() and target.read_bytes() != encode(blind):
        raise SystemExit("Refusing to change an existing blind-v1 split")
    write(ROOT / "data/pairs-v2.jsonl", train)
    write(target, blind)


if __name__ == "__main__":
    main()
