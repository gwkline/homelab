import argparse
import os
import sqlite3
from contextlib import closing
from pathlib import Path

from snapshot_policy import (
    CONFIGS, DEFAULT_INVENTORY, JOBS, STATE_DATABASES, check_integrity, confirm_identity,
    database_file, scan_files,
)
from startup_policy import check_config, check_jobs, check_session_schema


def verify_restore(root, inventory):
    if root.is_symlink() or not root.is_dir():
        raise ValueError("Restored state directory is missing or invalid")
    databases = 0
    jobs = not_paused = 0
    for relative, identity in scan_files(root, inventory, restoring=True).items():
        path = root / relative
        confirm_identity(path.lstat(), relative, identity)
        if relative in CONFIGS:
            check_config(path)
        elif relative in JOBS:
            total, active = check_jobs(path)
            jobs += total
            not_paused += active
        with path.open("rb") as file:
            confirm_identity(os.fstat(file.fileno()), relative, identity)
            if not database_file(path, file):
                continue
        uri = path.as_uri() + "?mode=ro&immutable=1"
        with closing(sqlite3.connect(uri, uri=True)) as connection:
            check_integrity(connection)
            if relative in STATE_DATABASES:
                check_session_schema(connection)
        databases += 1
    return databases, jobs, not_paused


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--restore-dir", type=lambda value: Path(value).absolute(), required=True)
    parser.add_argument("--inventory", type=Path, default=DEFAULT_INVENTORY)
    args = parser.parse_args()
    try:
        databases, jobs, not_paused = verify_restore(args.restore_dir, args.inventory)
    except UnicodeError:
        parser.exit(1, "Hermes restore drill failed: expected UTF-8 state metadata\n")
    except ValueError as error:
        parser.exit(1, f"Hermes restore drill failed: {error}\n")
    except (OSError, sqlite3.Error):
        parser.exit(1, "Hermes restore drill failed: cannot read or validate restored state\n")
    print(
        f"Hermes restore drill passed: both profiles present, {databases} SQLite databases checked, "
        f"{jobs} cron jobs ({not_paused} not paused or disabled)"
    )


if __name__ == "__main__":
    main()
