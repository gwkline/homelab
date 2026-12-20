"""Publish one aggregate report to its dedicated Linux export directory."""
import argparse
import json
import os
from pathlib import Path
import sqlite3
import stat
import sys
import tempfile
import time

import history


def disk_report(source, now):
    fd = os.open(source, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as stream:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
            raise ValueError
        raw = stream.read(1025)
    if len(raw) > 1024:
        raise ValueError
    data = json.loads(raw)
    if not isinstance(data, dict) or type(data.get("format")) is not int or data["format"] != 1:
        raise ValueError
    observed, findings, media = data.get("observed_at"), data.get("findings"), data.get("media")
    if type(observed) is not int or not 0 < observed <= now:
        raise ValueError
    if not isinstance(findings, list) or not findings or any(
        item not in ("ready", "pressure", "root", "unverified") for item in findings
    ):
        raise ValueError
    if len(set(findings)) != len(findings) or ("ready" in findings and len(findings) != 1):
        raise ValueError
    if media is None:
        if "unverified" not in findings or "pressure" in findings:
            raise ValueError
    else:
        if not isinstance(media, dict):
            raise ValueError
        free, total = media.get("available_bytes"), media.get("capacity_bytes")
        if type(free) is not int or type(total) is not int or not 0 <= free <= total or not total:
            raise ValueError
        if (free * 4 < total) != ("pressure" in findings):
            raise ValueError
        media = {"available_bytes": free, "capacity_bytes": total}
    # Never forward arbitrary fields or refresh the original observation time.
    return {"format": 1, "observed_at": observed, "findings": findings, "media": media}


def publish(kind, source, directory, now):
    if not directory.is_absolute() or directory.resolve(strict=True) != directory:
        raise ValueError
    info = directory.stat()
    if not directory.is_dir() or info.st_uid != os.getuid() or info.st_mode & 0o027:
        raise ValueError
    resolved = source.resolve(strict=True)
    if directory in resolved.parents or source.is_symlink():
        raise ValueError
    if kind == "disk":
        report = disk_report(source, now)
        name, limit = "disk.json", 1024
    elif kind == "recovery":
        report = history.run(argparse.Namespace(database=source, kind="summary"), now)
        name, limit = "recovery.json", 8192
    else:
        raise ValueError
    # Refuse a shared directory, including the other publisher's export.
    if any(entry.name != name or entry.is_symlink() or not entry.is_file()
           for entry in directory.iterdir()):
        raise ValueError
    encoded = json.dumps(report, separators=(",", ":")).encode("ascii")
    if len(encoded) > limit:
        raise ValueError
    fd, temporary = tempfile.mkstemp(dir=directory)
    try:
        with os.fdopen(fd, "wb") as stream:
            stream.write(encoded)
            stream.flush()
            if os.fstat(fd).st_gid != info.st_gid:
                raise ValueError
            os.fchmod(fd, 0o640)
            os.fsync(fd)
        os.replace(temporary, directory / name)
    finally:
        Path(temporary).unlink(missing_ok=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("kind", choices=("disk", "recovery"))
    parser.add_argument("source", type=Path)
    parser.add_argument("directory", type=Path)
    args = parser.parse_args()
    try:
        publish(args.kind, args.source, args.directory, int(time.time()))
        return 0
    except (OSError, ValueError, RuntimeError, sqlite3.Error, OverflowError):
        print("Photos report unavailable", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
