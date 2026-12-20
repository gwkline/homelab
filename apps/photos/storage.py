"""Read-only Linux host check for the planned media filesystem."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import sys
import uuid


def evaluate(mount, expected_uuid, required_bytes):
    if not mount.is_absolute() or mount.resolve(strict=True) != mount or not mount.is_dir():
        return {"status": "invalid_mount"}
    if not mount.is_mount() or mount.stat().st_dev == Path("/").stat().st_dev:
        return {"status": "missing_or_root"}
    identity = subprocess.run(
        ["findmnt", "--noheadings", "--raw", "--output", "UUID", "--mountpoint", str(mount)],
        check=True, capture_output=True, text=True, timeout=5,
    )
    if identity.stdout.strip().lower() != str(expected_uuid):
        return {"status": "wrong_filesystem"}
    stats = os.statvfs(mount)
    if stats.f_flag & os.ST_RDONLY:
        return {"status": "read_only"}
    available = stats.f_bavail * stats.f_frsize
    capacity = stats.f_blocks * stats.f_frsize
    if capacity <= 0 or not 0 <= available <= capacity:
        return {"status": "unverified"}
    # Keep the reserve even after the planned batch and derived files land.
    enough = (available - required_bytes) * 4 >= capacity
    return {"status": "ready" if enough else "pressure",
            "available_bytes": available, "capacity_bytes": capacity}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mount", type=Path)
    parser.add_argument("filesystem_uuid", type=uuid.UUID)
    parser.add_argument("--incoming-gb", type=int, required=True,
                        help="new originals in decimal GB, rounded up")
    args = parser.parse_args()
    if args.incoming_gb < 0:
        parser.error("incoming size must be nonnegative")
    try:
        result = evaluate(args.mount, args.filesystem_uuid, args.incoming_gb * 1_200_000_000)
    except (OSError, RuntimeError, subprocess.SubprocessError):
        result = {"status": "unverified"}
    print(json.dumps(result))
    return int(result["status"] != "ready")


if __name__ == "__main__":
    sys.exit(main())
