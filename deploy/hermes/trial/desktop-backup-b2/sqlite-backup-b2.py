import argparse
import json
import os
import shutil
import sqlite3
import stat
import tempfile
from contextlib import ExitStack, closing
from pathlib import Path

from snapshot_policy import (
    CONFIGS, DEFAULT_INVENTORY, JOBS, MANIFEST, STATE_DATABASES, check_integrity,
    confirm_identity, database_file, file_identity, manifest_paths, scan_files,
)
from startup_policy import check_config, check_jobs, check_session_schema


def write_database(reader, target, state_database):
    with closing(sqlite3.connect(target)) as writer:
        reader.backup(writer, pages=256)
        if writer.execute("PRAGMA journal_mode=DELETE").fetchone() != ("delete",):
            raise ValueError("Could not remove SQLite WAL dependency")
        check_integrity(writer)
        if state_database:
            check_session_schema(writer)


def has_sidecars(source):
    sidecars = (source.with_name(source.name + suffix) for suffix in ("-wal", "-shm", "-journal"))
    return any(os.path.lexists(path) for path in sidecars)


def version(metadata):
    return metadata.st_dev, metadata.st_ino, metadata.st_size, metadata.st_mtime_ns, metadata.st_ctime_ns


def snapshot_database(source, file, original, target, relative):
    identity = file_identity(original)
    state_database = relative in STATE_DATABASES
    before = source.lstat()
    confirm_identity(before, relative, identity)
    if before.st_size != original.st_size:
        raise ValueError("SQLite source changed before opening")
    with ExitStack() as resources:
        try:
            reader = resources.enter_context(closing(sqlite3.connect(source.as_uri() + "?mode=ro", uri=True)))
            after = source.lstat()
            confirm_identity(after, relative, identity)
            if version(after) != version(before):
                raise ValueError("SQLite source changed while opening")
            reader.execute("PRAGMA schema_version").fetchone()
        except sqlite3.OperationalError as error:
            if error.sqlite_errorcode & 0xff != sqlite3.SQLITE_READONLY or has_sidecars(source):
                raise
        else:
            write_database(reader, target, state_database)
            confirm_identity(source.lstat(), relative, identity)
            return

    # Opening an idle WAL database can need writable sidecars even for a read.
    with tempfile.TemporaryDirectory(dir=target.parent) as work:
        copy = Path(work) / "database"
        with copy.open("wb") as writer:
            current = os.fstat(file.fileno())
            confirm_identity(current, relative, identity)
            if version(before) != version(current) or has_sidecars(source):
                raise ValueError("SQLite source changed before copying")
            file.seek(0)
            shutil.copyfileobj(file, writer)
        if version(before) != version(source.lstat()) or has_sidecars(source):
            raise ValueError("SQLite source changed during copy")
        with closing(sqlite3.connect(copy)) as reader:
            write_database(reader, target, state_database)


def copy_state(source, stage, inventory):
    files = scan_files(source, inventory)
    for relative, identity in files.items():
        path = source / relative
        target = stage / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        with path.open("rb") as file:
            original = os.fstat(file.fileno())
            confirm_identity(original, relative, identity)
            if database_file(path, file):
                snapshot_database(path, file, original, target, relative)
            else:
                file.seek(0)
                with target.open("wb") as out:
                    shutil.copyfileobj(file, out)
                if version(os.fstat(file.fileno())) != version(original):
                    raise ValueError("Source changed during copy")
                target.chmod(0o700 if original.st_mode & stat.S_IXUSR else 0o600)
        confirm_identity(path.lstat(), relative, identity)
        if relative in CONFIGS:
            check_config(target)
        elif relative in JOBS:
            check_jobs(target)
    (stage / MANIFEST).write_text(json.dumps(manifest_paths(files)) + "\n", encoding="utf-8")


def publish_snapshot(volume, target, inventory):
    marker = volume / ".hermes-state"
    if marker.is_symlink() or not marker.is_file() or marker.read_bytes() != b"hermes-desktop\n":
        raise ValueError("Dedicated Hermes SSD marker is missing or invalid")
    source = volume / "state"
    if source.is_symlink() or not source.is_dir():
        raise ValueError("Dedicated Hermes state directory is missing or invalid")
    if target.exists() or target.is_symlink() or target.resolve().is_relative_to(source.resolve()):
        raise ValueError("Snapshot target must be new and outside the live state tree")
    with tempfile.TemporaryDirectory(prefix=".hermes-stage-", dir=target.parent) as stage:
        copy_state(source, Path(stage), inventory)
        Path(stage).rename(target)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--source", type=lambda value: Path(value).absolute(), required=True)
    parser.add_argument("--output", type=lambda value: Path(value).absolute(), required=True)
    parser.add_argument("--inventory", type=Path, default=DEFAULT_INVENTORY)
    args = parser.parse_args()
    os.umask(0o077)
    try:
        publish_snapshot(args.source, args.output, args.inventory)
    except UnicodeError:
        parser.exit(1, "Hermes snapshot failed: expected UTF-8 state metadata\n")
    except ValueError as error:
        parser.exit(1, f"Hermes snapshot failed: {error}\n")
    except (OSError, sqlite3.Error):
        parser.exit(1, "Hermes snapshot failed: cannot copy or validate state\n")


if __name__ == "__main__":
    main()
