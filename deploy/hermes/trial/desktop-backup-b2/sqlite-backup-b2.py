import argparse
import os
import shutil
import sqlite3
import stat
import tempfile
from contextlib import ExitStack, closing
from pathlib import Path

from snapshot_policy import CONFIGS, DEFAULT_INVENTORY, check_integrity, database_file, scan_files
from startup_policy import check_config


def write_database(reader, target):
    with closing(sqlite3.connect(target)) as writer:
        reader.backup(writer, pages=256)
        if writer.execute("PRAGMA journal_mode=DELETE").fetchone() != ("delete",):
            raise ValueError("Could not remove SQLite WAL dependency")
        check_integrity(writer)


def has_sidecars(source):
    sidecars = (source.with_name(source.name + suffix) for suffix in ("-wal", "-shm", "-journal"))
    return any(os.path.lexists(path) for path in sidecars)


def version(metadata):
    return metadata.st_dev, metadata.st_ino, metadata.st_size, metadata.st_mtime_ns, metadata.st_ctime_ns


def snapshot_database(source, target):
    with ExitStack() as resources:
        try:
            reader = resources.enter_context(closing(sqlite3.connect(source.as_uri() + "?mode=ro", uri=True)))
            reader.execute("PRAGMA schema_version").fetchone()
        except sqlite3.OperationalError as error:
            if error.sqlite_errorcode & 0xff != sqlite3.SQLITE_READONLY or has_sidecars(source):
                raise
        else:
            write_database(reader, target)
            return

    # Opening an idle WAL database can need writable sidecars even for a read.
    with tempfile.TemporaryDirectory(dir=target.parent) as work:
        copy = Path(work) / "database"
        before = source.lstat()
        with source.open("rb") as reader, copy.open("wb") as writer:
            if version(before) != version(os.fstat(reader.fileno())) or has_sidecars(source):
                raise ValueError("SQLite source changed before copying")
            shutil.copyfileobj(reader, writer)
        if version(before) != version(source.lstat()) or has_sidecars(source):
            raise ValueError("SQLite source changed during copy")
        with closing(sqlite3.connect(copy)) as reader:
            write_database(reader, target)


def copy_state(source, stage, inventory):
    for relative in scan_files(source, inventory):
        path = source / relative
        original = path.lstat()
        if not stat.S_ISREG(original.st_mode):
            raise ValueError("Source is no longer a regular file")
        target = stage / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        with path.open("rb") as file:
            if database_file(path, file):
                snapshot_database(path, target)
            else:
                file.seek(0)
                with target.open("wb") as out:
                    shutil.copyfileobj(file, out)
                if version(os.fstat(file.fileno())) != version(original):
                    raise ValueError("Source changed during copy")
                target.chmod(0o700 if original.st_mode & stat.S_IXUSR else 0o600)
        if relative in CONFIGS:
            check_config(target)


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
