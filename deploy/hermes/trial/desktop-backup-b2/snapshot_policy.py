import json
import os
import re
import stat
from pathlib import Path


EXCLUDED = {
    ".credentials", ".disk-reserve", ".git", ".netrc", ".reserve", ".tmp", ".venv",
    "auth.json", "cache", "caches", "credentials", "credentials.json", "disk-reserve",
    "disk-reserve.bin", "home", "log", "logs", "lost+found", "mcp-tokens", "netrc",
    "node_modules", "oauth", "photon", "reserve", "reserve.img", "runtime", "snapshots",
    "temp", "tmp", "tokens", "tokens.json",
}
EXCLUDED_TOKENS = {
    "auth", "oauth", "cred", "creds", "credential", "credentials", "token", "tokens",
    "secret", "secrets", "key", "keys", "pem", "p12", "pfx", "env", "netrc",
    "reserve", "log", "logs", "lock", "pid", "sock", "socket", "tmp", "temp",
    "swp", "swo", "wal", "shm", "journal", "cache", "caches", "runtime",
}
EXCLUDED_PREFIXES = (".env", "auth.json", "mcp-tokens", "id_rsa", "id_ed25519")
DATABASE_SUFFIXES = {".db", ".sqlite", ".sqlite3"}
SQLITE_HEADER = b"SQLite format 3\0"
PROFILES = {"default": Path(), "homelab": Path("profiles/homelab")}
CONFIGS = {profile / "config.yaml" for profile in PROFILES.values()}
STATE_DATABASES = {profile / "state.db" for profile in PROFILES.values()}
JOBS = {
    profile / name
    for profile in PROFILES.values()
    for name in ("jobs.json", "cron/jobs.json")
}
REQUIRED = CONFIGS | STATE_DATABASES
DEFAULT_INVENTORY = Path(__file__).with_name("extra-paths.txt")
MANIFEST = Path(".snapshot-manifest.json")


def excluded(name):
    name = name.casefold()
    return (
        name in EXCLUDED or name.startswith(EXCLUDED_PREFIXES)
        or bool(EXCLUDED_TOKENS.intersection(re.split(r"[^a-z0-9]+", name)))
    )


def allowed_files(inventory):
    required = REQUIRED.copy()
    for line_number, raw in enumerate(inventory.read_text(encoding="utf-8").splitlines(), 1):
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        fields = line.split(maxsplit=1)
        if len(fields) != 2 or fields[0] not in PROFILES:
            raise ValueError(f"Invalid inventory entry on line {line_number}")
        profile, path = fields
        parts = path.split("/")
        if any(part in {"", ".", ".."} for part in parts) or any(
            ord(char) < 32 or ord(char) == 127 or char == "\\" for char in path
        ) or (profile == "default" and parts[0] == "profiles"):
            raise ValueError(f"Invalid inventory path on line {line_number}")
        if any(excluded(part) or part == MANIFEST.name for part in parts):
            raise ValueError(f"Inventory lists an excluded path on line {line_number}")
        required.add(PROFILES[profile] / path)
    allowed = required | JOBS
    directories = {parent for path in allowed for parent in path.parents}
    if directories & allowed:
        raise ValueError("Inventory treats the same path as both a file and a directory")
    return allowed, directories, required


def file_identity(metadata):
    return metadata.st_dev, metadata.st_ino


def require_single_link(metadata, relative):
    if not stat.S_ISREG(metadata.st_mode):
        raise ValueError("Expected a regular file at " + json.dumps(relative.as_posix()))
    if metadata.st_nlink != 1:
        raise ValueError("Hard-linked state file: " + json.dumps(relative.as_posix()))


def scan_files(root, inventory, restoring=False):
    allowed, directories, required = allowed_files(inventory)
    if restoring:
        allowed.add(MANIFEST)
    files = {}
    observed = set()
    aliased = set()
    found_directories = set()
    unlisted = []
    found_excluded = False

    def visit(directory, skipping=False):
        nonlocal found_excluded
        for entry in (root / directory).iterdir():
            relative = directory / entry.name
            ignored = skipping or excluded(entry.name)
            if ignored:
                found_excluded = True
            if not ignored and relative not in allowed and relative not in directories:
                unlisted.append(relative.as_posix())
                continue
            metadata = entry.lstat()
            identity = file_identity(metadata)
            if stat.S_ISREG(metadata.st_mode):
                if identity in observed:
                    aliased.add(identity)
                observed.add(identity)
            if ignored:
                if stat.S_ISDIR(metadata.st_mode):
                    visit(relative, skipping=True)
            elif relative in directories and stat.S_ISDIR(metadata.st_mode):
                found_directories.add(relative)
                visit(relative)
            elif relative in allowed:
                require_single_link(metadata, relative)
                files[relative] = identity
            else:
                raise ValueError("Expected a directory at " + json.dumps(relative.as_posix()))

    visit(Path())
    for relative, identity in files.items():
        if identity in aliased:
            raise ValueError("Hard-linked state file: " + json.dumps(relative.as_posix()))
    if restoring and found_excluded:
        raise ValueError("Restored state contains an excluded entry")
    if unlisted:
        raise ValueError("Unlisted state paths: " + ", ".join(map(json.dumps, sorted(unlisted))))
    if not REQUIRED <= files.keys():
        raise ValueError("Expected config.yaml and state.db for both Hermes profiles")
    missing = required - files.keys()
    if missing:
        raise ValueError("Missing inventoried state paths: " + ", ".join(
            json.dumps(path.as_posix()) for path in sorted(missing)
        ))
    if restoring:
        if MANIFEST not in files:
            raise ValueError("Snapshot manifest is missing")
        expected = files.pop(MANIFEST)
        with (root / MANIFEST).open(encoding="utf-8") as stream:
            confirm_identity(os.fstat(stream.fileno()), MANIFEST, expected)
            manifest = json.load(stream)
        if manifest != manifest_paths(files) or found_directories != {
            parent for path in files for parent in path.parents if parent != Path()
        }:
            raise ValueError("Snapshot manifest does not match restored file set")
    return files


def manifest_paths(files):
    return sorted(path.as_posix() for path in files)


def confirm_identity(metadata, relative, expected):
    require_single_link(metadata, relative)
    if file_identity(metadata) != expected:
        raise ValueError("State file changed: " + json.dumps(relative.as_posix()))


def database_file(path, file):
    if file.read(len(SQLITE_HEADER)) == SQLITE_HEADER:
        return True
    if path.suffix.lower() in DATABASE_SUFFIXES:
        raise ValueError("Expected a SQLite database")
    return False


def check_integrity(connection):
    if connection.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
        raise ValueError("SQLite integrity check failed")
