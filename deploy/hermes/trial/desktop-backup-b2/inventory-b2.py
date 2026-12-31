import argparse
import json
import os
import stat
import sys
from pathlib import Path

from snapshot_policy import (
    BUILT_INS, EPHEMERAL, MANIFEST, PROFILES, REQUIRED, file_identity, require_single_link,
    state_entries, valid_inventory_path,
)


def discover(root):
    candidates = []
    problems = []
    found = set()
    identities = set()
    built_in_dirs = {parent for path in BUILT_INS for parent in path.parents}

    def visit(directory):
        for relative, metadata in state_entries(root, directory):
            if metadata is None:
                continue
            name = json.dumps(relative.as_posix())
            if relative in EPHEMERAL or relative.name == MANIFEST.name:
                problems.append("Reserved snapshot path: " + name)
                continue
            if stat.S_ISDIR(metadata.st_mode) and relative not in BUILT_INS:
                visit(relative)
                continue
            try:
                require_single_link(metadata, relative)
                if relative in built_in_dirs:
                    raise ValueError("Expected a directory at " + name)
                identity = file_identity(metadata)
                if identity in identities:
                    raise ValueError("Shared file identity: " + name)
                identities.add(identity)
            except ValueError as error:
                problems.append(str(error))
                continue
            if relative in BUILT_INS:
                found.add(relative)
                continue
            profile = "homelab" if relative.is_relative_to(PROFILES["homelab"]) else "default"
            path = relative.relative_to(PROFILES[profile]).as_posix()
            if not metadata.st_size or not valid_inventory_path(profile, path):
                problems.append("Needs manual resolution: " + name)
                continue
            candidates.append(f"{profile} {path}")

    visit(Path())
    for relative in sorted(REQUIRED - found):
        problems.append("Missing valid required path: " + json.dumps(relative.as_posix()))
    return sorted(candidates), sorted(problems)


def main():
    parser = argparse.ArgumentParser(description="List private Hermes inventory candidates without reading file contents.")
    parser.add_argument("--state-dir", required=True, type=Path)
    parser.add_argument("--output", type=Path, help="new private report file outside the state directory")
    args = parser.parse_args()
    root = args.state_dir
    try:
        if root.is_symlink() or not root.is_dir():
            parser.exit(1, "Expected a real Hermes state directory\n")
        candidates, problems = discover(root)
        if problems:
            parser.exit(1, "\n".join(problems) + "\n")
        report = f"# {len(candidates)} unreviewed path candidates; nothing is approved\n"
        report += "".join(f"# {line}\n" for line in candidates)
        if args.output is None:
            sys.stdout.write(report)
        else:
            if args.output.resolve().is_relative_to(root.resolve()):
                parser.exit(1, "Report must be outside the state directory\n")
            descriptor = os.open(args.output, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            with os.fdopen(descriptor, "w", encoding="utf-8") as stream:
                stream.write(report)
    except (OSError, ValueError, RecursionError):
        parser.exit(1, "Cannot inspect state or write a new private report\n")


if __name__ == "__main__":
    main()
