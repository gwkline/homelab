"""Report host disk status without sending measurements or private identifiers."""
import argparse
import http.client
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time
import uuid

from storage import evaluate

REMINDER = 6 * 3600
MESSAGES = {
    "ready": "Photos disk checks passed.",
    "root": "System disk has less than 10% available. Check host storage.",
    "pressure": "Photos storage has less than 25% available. Pause imports.",
    "unverified": "Photos storage could not be verified. Check the mount before uploading.",
    "test": "Photos disk monitor delivery test.",
}


def observe(mount, expected):
    findings = set()
    volume = None
    try:
        root = os.statvfs("/")
        if root.f_blocks <= 0 or root.f_flag & os.ST_RDONLY:
            findings.add("unverified")
        elif root.f_bavail * 10 < root.f_blocks:
            findings.add("root")
    except OSError:
        findings.add("unverified")
    try:
        result = evaluate(mount, expected, 0)
        if result["status"] in ("ready", "pressure"):
            volume = {key: result[key] for key in ("available_bytes", "capacity_bytes")}
            if result["status"] == "pressure":
                findings.add("pressure")
        else:
            findings.add("unverified")
    except (OSError, RuntimeError, subprocess.SubprocessError):
        findings.add("unverified")
    return sorted(findings) or ["ready"], volume


def write_snapshot(directory, findings, volume, now):
    # Readers must see one complete observation, even during replacement.
    fd, name = tempfile.mkstemp(dir=directory)
    path = Path(name)
    try:
        with os.fdopen(fd, "w", encoding="ascii") as out:
            json.dump({"format": 1, "observed_at": now, "findings": findings,
                       "media": volume}, out)
        path.replace(directory / "disk.json")
    finally:
        path.unlink(missing_ok=True)


def notify(credential, findings):
    url = credential.read_text(encoding="ascii").strip()
    match = re.fullmatch(r"https://ntfy\.sh/([a-zA-Z0-9_-]{22,64})", url)
    if not match:
        raise ValueError
    # Pin the destination and reject redirects. The request path is a credential.
    client = http.client.HTTPSConnection("ntfy.sh", timeout=10)
    try:
        client.request("POST", "/" + match[1], " ".join(MESSAGES[f] for f in findings))
        if client.getresponse().status != 200:
            raise OSError
    finally:
        client.close()


def report(state, credential, findings, now):
    try:
        previous = json.loads(state.read_text())
    except FileNotFoundError:
        previous = {}
    except ValueError:
        previous = {}
    if isinstance(previous, dict) and previous.get("findings") == findings:
        sent = previous.get("sent")
        if isinstance(sent, int) and 0 <= now - sent < REMINDER:
            return
        if findings == ["ready"]:
            return
    notify(credential, findings)
    temporary = state.with_suffix(".tmp")
    temporary.write_text(json.dumps({"findings": findings, "sent": now}))
    temporary.replace(state)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--test", action="store_true")
    args = parser.parse_args()
    try:
        credential = Path(os.environ["CREDENTIALS_DIRECTORY"]) / "notify-url"
        if args.test:
            notify(credential, ["test"])
            return 0
        directory = Path(os.environ["STATE_DIRECTORY"])
        now = int(time.time())
        try:
            findings, volume = observe(Path(os.environ["MEDIA_MOUNT"]), uuid.UUID(os.environ["MEDIA_UUID"]))
        except (ValueError, KeyError):
            findings, volume = ["unverified"], None
        print(json.dumps({"disk_status": findings}))
        # A local write failure must not suppress an independent phone alert.
        try:
            write_snapshot(directory, findings, volume, now)
        finally:
            report(directory / "last.json", credential, findings, now)
        return int(findings != ["ready"])
    except (OSError, KeyError, ValueError, http.client.HTTPException):
        print("Disk monitor reporting failed", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
