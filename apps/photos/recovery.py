"""Record or verify a static Photos recovery set without the original server."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import stat
import sys

from inventory import fingerprint


def tree(root):
    """Include directory structure and empty marker files in a stable order."""
    digest = hashlib.sha256()
    files = total = 0

    def visit(folder):
        nonlocal files, total
        for path in sorted(folder.iterdir(), key=lambda p: os.fsencode(p.name)):
            info = path.lstat()
            if path.suffix.lower() == ".icloud" or (
                getattr(info, "st_flags", 0) & getattr(stat, "SF_DATALESS", 0)
            ):
                raise ValueError
            # POSIX names cannot contain NUL. The file digest has fixed length.
            name = os.fsencode(path.relative_to(root)) + b"\0"
            if stat.S_ISDIR(info.st_mode):
                digest.update(b"D" + name)
                visit(path)
            elif stat.S_ISREG(info.st_mode):
                digest.update(b"F" + name + fingerprint(path, info))
                files += 1
                total += info.st_size
            else:
                raise ValueError

    visit(root)
    if total == 0:
        raise ValueError
    return {"files": files, "bytes": total, "sha256": digest.hexdigest()}


def measure(root):
    # A dump must be staged separately from any automatic backups in media.
    if root.is_symlink() or not root.is_dir():
        raise ValueError
    if {p.name for p in root.iterdir()} != {"media", "config", "database.dump"}:
        raise ValueError
    media, config = root / "media", root / "config"
    if any(p.is_symlink() or not p.is_dir() for p in (media, config)):
        raise ValueError
    dump = root / "database.dump"
    info = dump.lstat()
    if not stat.S_ISREG(info.st_mode) or not info.st_size:
        raise ValueError
    return {
        "format": 1,
        "database": fingerprint(dump, info).hex(),
        "media": tree(media),
        "config": tree(config),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("record", "verify"))
    parser.add_argument("root", type=Path)
    parser.add_argument("reference", type=Path)
    args = parser.parse_args()
    try:
        if args.root.resolve(strict=True) in args.reference.resolve().parents:
            raise ValueError
        if args.action == "record":
            data = measure(args.root)
            # Never replace a previous recovery point or expose its fingerprints.
            fd = os.open(args.reference, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            with os.fdopen(fd, "w", encoding="ascii") as out:
                json.dump(data, out)
            print(json.dumps({"status": "recorded"}))
            return 0
        if not stat.S_ISREG(args.reference.lstat().st_mode):
            raise ValueError
        expected = json.loads(args.reference.read_bytes())
        if not isinstance(expected, dict) or expected.get("format") != 1:
            raise ValueError
        actual = measure(args.root)
        changed = [k for k in ("media", "database", "config") if actual[k] != expected.get(k)]
        print(json.dumps({"status": "mismatch" if changed else "files_verified",
                          "changed": changed}))
        return int(bool(changed))
    except (OSError, ValueError, RuntimeError):
        print(json.dumps({"status": "unverified"}))
        return 1


if __name__ == "__main__":
    sys.exit(main())
