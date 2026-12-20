"""Generate disposable Photos fixtures and compare two independent album downloads."""
import argparse
from collections import Counter
import hashlib
import json
from pathlib import Path
import struct
import sys
import zlib

from inventory import scan

# Same filenames across accounts, visibly distinct contents. A narrow row
# of bars belongs to A, two rows to B. Private cards have a dark background.
ACCOUNTS = ("A", "B")
KINDS = ("private", "shared")


def chunk(tag, payload):
    return (struct.pack(">I", len(payload)) + tag + payload
            + struct.pack(">I", zlib.crc32(tag + payload)))


def card(account, kind):
    width, height = 480, 320
    background = bytes.fromhex("172033" if kind == "private" else "fff3db")
    accent = bytes.fromhex("009d88" if account == "A" else "e25b33")
    centers = (160,) if account == "A" else (118, 202)
    plain = background * width
    stripe = background * 80 + accent * 320 + background * 80
    pixels = bytearray()
    for y in range(height):
        pixels.append(0)
        pixels.extend(stripe if any(abs(y - center) < 26 for center in centers) else plain)
    header = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header)
            + chunk(b"IDAT", zlib.compress(pixels, level=0)) + chunk(b"IEND", b""))


def create(root):
    if any(part.lower().endswith(".photoslibrary") for part in root.resolve().parts):
        raise ValueError
    root.mkdir(mode=0o700)
    for account in ACCOUNTS:
        folder = root / account
        folder.mkdir(mode=0o700)
        for kind in KINDS:
            (folder / (kind + ".png")).write_bytes(card(account, kind))


def check_album(first, second):
    for folder in (first, second):
        if folder.is_symlink() or not folder.is_dir():
            raise ValueError
        if any(part.lower().endswith(".photoslibrary") for part in folder.resolve(strict=True).parts):
            raise ValueError
    a, b = first.resolve(strict=True), second.resolve(strict=True)
    if a.samefile(b) or a in b.parents or b in a.parents:
        raise ValueError
    expected = Counter(hashlib.sha256(card(account, "shared")).digest() for account in ACCOUNTS)
    private = {hashlib.sha256(card(account, "private")).digest() for account in ACCOUNTS}
    identities = None
    failed = False
    private_found = False
    for folder in (a, b):
        totals, actual, identities, shared = scan(folder, True, identities)
        failed |= bool(totals["unresolved"] or actual != expected or shared)
        private_found |= bool(private.intersection(actual))
    if private_found:
        return "private_fixture_found"
    return "review" if failed else "album_matched"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("create").add_argument("new_folder", type=Path)
    check = commands.add_parser("check-album")
    check.add_argument("first_download", type=Path)
    check.add_argument("second_download", type=Path)
    args = parser.parse_args()
    try:
        if args.command == "create":
            create(args.new_folder)
            status = "created"
        else:
            status = check_album(args.first_download, args.second_download)
    except (OSError, ValueError, RuntimeError):
        status = "review"
    print(json.dumps({"status": status}))
    return int(status not in ("created", "album_matched"))


if __name__ == "__main__":
    sys.exit(main())
