import json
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


def excluded(name):
    name = name.casefold()
    return (
        name in EXCLUDED or name.startswith(EXCLUDED_PREFIXES)
        or bool(EXCLUDED_TOKENS.intersection(re.split(r"[^a-z0-9]+", name)))
    )


def allowed_files(inventory):
    allowed = REQUIRED | JOBS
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
        if any(excluded(part) for part in parts):
            raise ValueError(f"Inventory lists an excluded path on line {line_number}")
        allowed.add(PROFILES[profile] / path)
    directories = {parent for path in allowed for parent in path.parents}
    if directories & allowed:
        raise ValueError("Inventory treats the same path as both a file and a directory")
    return allowed, directories


def scan_files(root, inventory, restoring=False):
    allowed, directories = allowed_files(inventory)
    files = set()
    unlisted = []

    def visit(directory):
        for entry in (root / directory).iterdir():
            relative = directory / entry.name
            if excluded(entry.name):
                if restoring:
                    raise ValueError("Restored state contains an excluded entry")
                continue
            if relative not in allowed and relative not in directories:
                unlisted.append(relative.as_posix())
                continue
            mode = entry.lstat().st_mode
            if relative in directories and stat.S_ISDIR(mode):
                visit(relative)
            elif relative in allowed and stat.S_ISREG(mode):
                files.add(relative)
            else:
                raise ValueError("Expected a regular file or directory at " + json.dumps(relative.as_posix()))

    visit(Path())
    if unlisted:
        raise ValueError("Unlisted state paths: " + ", ".join(map(json.dumps, sorted(unlisted))))
    if not REQUIRED <= files:
        raise ValueError("Expected config.yaml and state.db for both Hermes profiles")
    return sorted(files)


def database_file(path, file):
    if file.read(len(SQLITE_HEADER)) == SQLITE_HEADER:
        return True
    if path.suffix.lower() in DATABASE_SUFFIXES:
        raise ValueError("Expected a SQLite database")
    return False


def check_integrity(connection):
    if connection.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
        raise ValueError("SQLite integrity check failed")
