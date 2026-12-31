import argparse
import os
import sqlite3
import stat
from contextlib import closing
from pathlib import Path

from snapshot_policy import PROFILES, check_integrity, database_file, excluded, walk_error


def verify_restore(root):
    if root.is_symlink() or not root.is_dir():
        raise ValueError("Restored state directory is missing or invalid")
    databases = []
    for directory, dirs, files in os.walk(root, onerror=walk_error):
        parent = Path(directory)
        for name in dirs + files:
            if excluded(name):
                raise ValueError("Restored state contains an excluded entry")
            if (parent / name).is_symlink():
                raise ValueError("Restored state contains a symlink")
        for name in files:
            path = parent / name
            if not stat.S_ISREG(path.lstat().st_mode):
                raise ValueError("Restored state contains a non-regular file")
            with path.open("rb") as file:
                if database_file(path, file):
                    databases.append(path.relative_to(root))

    if not PROFILES.issubset(databases):
        raise ValueError("Expected a state.db for both Hermes profiles")
    for relative in databases:
        uri = (root / relative).as_uri() + "?mode=ro&immutable=1"
        with closing(sqlite3.connect(uri, uri=True)) as connection:
            check_integrity(connection)
    return len(databases)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--restore-dir", type=lambda value: Path(value).absolute(), required=True)
    args = parser.parse_args()
    try:
        count = verify_restore(args.restore_dir)
    except ValueError as error:
        parser.exit(1, f"Hermes restore drill failed: {error}\n")
    except (OSError, sqlite3.Error):
        parser.exit(1, "Hermes restore drill failed: cannot read or validate restored state\n")
    print(f"Hermes restore drill passed: both profiles present, {count} SQLite databases checked")


if __name__ == "__main__":
    main()
