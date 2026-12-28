import argparse
import os
import shutil
import sqlite3
import stat
import tempfile
from contextlib import closing
from pathlib import Path


EXCLUDED = {
    ".git", ".venv", "auth.json", "cache", "caches", "home", "logs",
    "lost+found", "mcp-tokens", "node_modules", "photon", "runtime", "snapshots",
}
DATABASE_SUFFIXES = {".db", ".sqlite", ".sqlite3"}
SIDECARS = ("-journal", "-shm", "-wal")
PROFILES = (Path("state.db"), Path("profiles/homelab/state.db"))


def excluded(name):
    return name in EXCLUDED or name.startswith((".env", "auth.json.")) or name.endswith(SIDECARS)


def snapshot_database(source, target):
    with closing(sqlite3.connect(source.as_uri() + "?mode=ro", uri=True)) as reader:
        with closing(sqlite3.connect(target)) as writer:
            reader.backup(writer, pages=256)
            writer.execute("PRAGMA journal_mode=DELETE")
            if writer.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
                raise ValueError(f"SQLite integrity check failed: {source.name}")


def copy_state(source, stage):
    databases = set()

    def failed_walk(error):
        raise error

    for directory, dirs, files in os.walk(source, onerror=failed_walk):
        parent = Path(directory)
        dirs[:] = [name for name in dirs if not excluded(name) and not (parent / name).is_symlink()]
        for name in files:
            path = parent / name
            if excluded(name):
                continue
            original = path.lstat()
            if not stat.S_ISREG(original.st_mode):
                continue
            relative = path.relative_to(source)
            target = stage / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            with path.open("rb") as file:
                sqlite_header = file.read(16) == b"SQLite format 3\0"
                if sqlite_header or path.suffix in DATABASE_SUFFIXES:
                    if not sqlite_header:
                        raise ValueError(f"Expected a SQLite database: {relative}")
                    snapshot_database(path, target)
                    databases.add(relative)
                else:
                    file.seek(0)
                    with target.open("wb") as out:
                        shutil.copyfileobj(file, out)
                    if os.fstat(file.fileno()).st_mtime_ns != original.st_mtime_ns:
                        raise ValueError(f"Source changed during copy: {relative}")
                    target.chmod(0o700 if original.st_mode & stat.S_IXUSR else 0o600)
    if not set(PROFILES) <= databases:
        raise ValueError("Expected a state.db for both Hermes profiles")


def publish_snapshot(volume, target):
    marker = volume / ".hermes-state"
    if marker.is_symlink() or not marker.is_file() or marker.read_bytes() != b"hermes-desktop\n":
        raise ValueError("Dedicated Hermes SSD marker is missing or invalid")
    source = volume / "state"
    if source.is_symlink() or not source.is_dir():
        raise ValueError("Dedicated Hermes state directory is missing or invalid")
    if target.exists() or target.is_symlink() or target.resolve().is_relative_to(source.resolve()):
        raise ValueError("Snapshot target must be new and outside the live state tree")
    with tempfile.TemporaryDirectory(prefix=".hermes-stage-", dir=target.parent) as stage:
        copy_state(source, Path(stage))
        Path(stage).rename(target)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--source", type=lambda value: Path(value).absolute(), required=True)
    parser.add_argument("--output", type=lambda value: Path(value).absolute(), required=True)
    args = parser.parse_args()
    os.umask(0o077)
    try:
        publish_snapshot(args.source, args.output)
    except (OSError, ValueError, sqlite3.Error) as error:
        parser.exit(1, f"Hermes snapshot failed: {error}\n")


if __name__ == "__main__":
    main()
