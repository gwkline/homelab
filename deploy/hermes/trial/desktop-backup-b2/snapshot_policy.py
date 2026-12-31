from pathlib import Path


EXCLUDED = {
    ".credentials", ".disk-reserve", ".git", ".netrc", ".reserve", ".tmp", ".venv",
    "auth.json", "cache", "caches", "credentials", "credentials.json", "disk-reserve",
    "disk-reserve.bin", "home", "log", "logs", "lost+found", "mcp-tokens", "netrc",
    "node_modules", "oauth", "photon", "reserve", "reserve.img", "runtime", "snapshots",
    "temp", "tmp", "tokens", "tokens.json",
}
PREFIXES = (".env", "auth.json.", "id_rsa", "id_ed25519")
SUFFIXES = (
    ".key", ".pem", ".p12", ".pfx", ".secret", ".token", ".log", ".reserve",
    ".tmp", ".swp", ".swo", ".pid", ".sock", ".lock", "-journal", "-shm", "-wal",
)
DATABASE_SUFFIXES = {".db", ".sqlite", ".sqlite3"}
SQLITE_HEADER = b"SQLite format 3\0"
PROFILES = {Path("state.db"), Path("profiles/homelab/state.db")}


def excluded(name):
    name = name.lower()
    return (
        name in EXCLUDED or name.startswith(PREFIXES) or name.endswith(SUFFIXES)
        or ".log." in name
    )


def database_file(path, file):
    if file.read(len(SQLITE_HEADER)) == SQLITE_HEADER:
        return True
    if path.suffix.lower() in DATABASE_SUFFIXES:
        raise ValueError("Expected a SQLite database")
    return False


def check_integrity(connection):
    if connection.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
        raise ValueError("SQLite integrity check failed")


def walk_error(error):
    raise error
