"""Offline reconciliation of static export trees. Never emit paths or hashes."""
import argparse
from collections import Counter
import hashlib
import json
import os
from pathlib import Path
import stat
import sys

PHOTOS = set(".jpg .jpeg .heic .heif .png .webp .dng .tif .tiff .gif .avif .cr2 .cr3 .nef .arw .raf .rw2".split())
VIDEOS = set(".mov .mp4 .m4v .avi .mkv .mts .m2ts .3gp .webm .mpg .mpeg".split())


def fingerprint(path, before):
    # A replacement between enumeration and open must not redirect a read.
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as stream:
        if os.fstat(fd) != before:
            raise OSError
        digest = hashlib.sha256()
        size = 0
        while block := stream.read(1024 * 1024):
            digest.update(block)
            size += len(block)
        after = os.fstat(fd)
        if (size != before.st_size or before.st_mtime_ns != after.st_mtime_ns
                or before.st_ctime_ns != after.st_ctime_ns):
            raise OSError
        return digest.digest()


def scan(root, verify):
    totals = Counter(files=0, bytes=0, photos=0, videos=0, other=0,
                     placeholders=0, unresolved=0)
    hashes = Counter()

    def error(_):
        totals["unresolved"] += 1

    for directory, dirs, files in os.walk(root, onerror=error):
        for name in dirs.copy():
            path = Path(directory, name)
            if path.is_symlink() or name.lower().endswith(".photoslibrary"):
                dirs.remove(name)
                error(None)
        for name in files:
            path = Path(directory, name)
            try:
                info = path.lstat()
                ext = path.suffix.lower()
                if ext == ".icloud" or getattr(info, "st_flags", 0) & getattr(stat, "SF_DATALESS", 0):
                    totals["placeholders"] += 1
                    error(None)
                    continue
                if not stat.S_ISREG(info.st_mode) or not info.st_size:
                    error(None)
                    continue
                if verify:
                    hashes[fingerprint(path, info)] += 1
                totals["files"] += 1
                totals["bytes"] += info.st_size
                totals["photos" if ext in PHOTOS else "videos" if ext in VIDEOS else "other"] += 1
            except OSError as exc:
                error(exc)
    return totals, hashes


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("export", type=Path)
    parser.add_argument("--copy", type=Path, help="also hash and compare a separate static tree")
    parser.add_argument("--annual-gb", type=int, required=True, help="expected whole family additions")
    args = parser.parse_args()
    if args.annual_gb < 0:
        parser.error("growth must be nonnegative")
    roots = [args.export] + ([args.copy] if args.copy else [])
    try:
        if any(p.is_symlink() or not p.is_dir() or p.resolve().name.lower().endswith(".photoslibrary")
               for p in roots):
            parser.error("use exported folders, without links or library bundles")
        if args.copy:
            a, b = (p.resolve(strict=True) for p in roots)
            if a.samefile(b) or a in b.parents or b in a.parents:
                parser.error("use separate, non-overlapping folders")
    except (RuntimeError, OSError):
        parser.error("cannot inspect the supplied folders")
    source, expected = scan(args.export, bool(args.copy))
    result = {"export": source, "annual_gb": args.annual_gb}
    failed = bool(source["unresolved"] or not source["files"])
    if not failed:
        # 20% for derived files and 25% free space, rounded up to decimal GB.
        projected = source["bytes"] + 3 * args.annual_gb * 10**9
        result["primary_gb_3y"] = -(-projected * 8 // (5 * 10**9))
    if args.copy:
        copy, actual = scan(args.copy, True)
        result.update(copy=copy, missing=sum((expected - actual).values()),
                      extra=sum((actual - expected).values()),
                      same_filesystem=a.stat().st_dev == b.stat().st_dev)
        failed |= bool(copy["unresolved"] or expected != actual)
    result["status"] = "review" if failed else "matched" if args.copy else "estimate_only"
    print(json.dumps(result, indent=2))
    return int(failed)


if __name__ == "__main__":
    sys.exit(main())
