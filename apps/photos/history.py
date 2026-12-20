"""Keep a private, operator-reported history of Photos backups and restore drills."""
import argparse
from contextlib import closing
import json
import os
from pathlib import Path
import sqlite3
import stat
import sys
import time

DESTINATIONS = ("local", "offsite")
CHECKS = ("files", "isolated", "library", "privacy")
SCHEMA = """
CREATE TABLE attempts (
    destination TEXT NOT NULL,
    kind TEXT NOT NULL,
    finished INTEGER NOT NULL,
    point INTEGER,
    started INTEGER,
    passed INTEGER NOT NULL,
    PRIMARY KEY (destination, kind, finished)
)
"""


def record(db, args, now):
    if not 0 < args.finished <= now:
        raise ValueError
    if args.point is not None and not 0 < args.point <= args.finished:
        raise ValueError
    if args.passed and args.point is None:
        raise ValueError
    if args.kind == "drill":
        if not 0 < args.started < args.finished:
            raise ValueError
        if args.point is not None and args.point > args.started:
            raise ValueError
        if args.passed and not all(getattr(args, check) for check in CHECKS):
            raise ValueError
    with db:
        db.execute("INSERT INTO attempts VALUES (?, ?, ?, ?, ?, ?)",
                   (args.destination, args.kind, args.finished, args.point,
                    getattr(args, "started", None), args.passed))


def recent(db, destination, kind, now):
    # Keep the last success visible even after a long run of failures.
    rows = db.execute("""
        SELECT finished, point, started, passed FROM attempts
        WHERE destination = ? AND kind = ? AND
            (finished IN (SELECT finished FROM attempts WHERE destination = ?
                          AND kind = ? ORDER BY finished DESC LIMIT 7)
             OR finished = (SELECT MAX(finished) FROM attempts
                            WHERE destination = ? AND kind = ? AND passed = 1))
        ORDER BY finished DESC
    """, (destination, kind) * 3)
    events = []
    for finished, point, started, passed in rows:
        if type(finished) is not int or not 0 < finished <= now or passed not in (0, 1):
            raise ValueError
        if point is not None and (type(point) is not int or not 0 < point <= finished):
            raise ValueError
        if passed and point is None:
            raise ValueError
        event = {"finished": finished, "point": point, "passed": bool(passed)}
        if kind == "drill":
            if type(started) is not int or not (point or 1) <= started < finished:
                raise ValueError
            event["seconds"] = finished - started
        events.append(event)
    return {"recent": events[:7], "last_pass": next((e for e in events if e["passed"]), None)}


def run(args, now):
    path = args.database
    if args.kind == "init":
        os.close(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600))
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_mode & 0o077 or info.st_uid != os.getuid():
        raise ValueError
    mode = "ro" if args.kind == "summary" else "rw"
    with closing(sqlite3.connect(path.absolute().as_uri() + "?mode=" + mode, uri=True)) as db:
        if args.kind == "init":
            db.execute(SCHEMA)
        elif args.kind == "summary":
            db.execute("BEGIN")
            return {"format": 1, "observed_at": now, **{
                dest: {kind: recent(db, dest, kind, now) for kind in ("backup", "drill")}
                for dest in DESTINATIONS
            }}
        else:
            record(db, args, now)
    return {"status": "initialized" if args.kind == "init" else "recorded"}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("database", type=Path)
    commands = parser.add_subparsers(dest="kind", required=True)
    commands.add_parser("init")
    commands.add_parser("summary")
    for kind in ("backup", "drill"):
        command = commands.add_parser(kind)
        command.add_argument("destination", choices=DESTINATIONS)
        command.add_argument("--finished", type=int, required=True)
        command.add_argument("--point", type=int)
        outcome = command.add_mutually_exclusive_group(required=True)
        outcome.add_argument("--passed", action="store_true")
        outcome.add_argument("--failed", action="store_true")
        if kind == "drill":
            command.add_argument("--started", type=int, required=True)
            for check in CHECKS:
                command.add_argument("--" + check, action="store_true")
    args = parser.parse_args()
    try:
        print(json.dumps(run(args, int(time.time()))))
        return 0
    except (OSError, ValueError, sqlite3.Error, OverflowError):
        print(json.dumps({"status": "unavailable"}))
        return 1


if __name__ == "__main__":
    sys.exit(main())
