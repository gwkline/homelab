import json
import sqlite3
import stat
import sys
from contextlib import closing
from pathlib import Path


def unique_mapping(pairs):
    result = {}
    for key, value in pairs:
        if not isinstance(key, str) or key in result:
            raise ValueError("expected unique string keys")
        result[key] = value
    return result


def invalid_json_constant(_value):
    raise ValueError("expected standard JSON")


def read_json(text):
    return json.loads(text, object_pairs_hook=unique_mapping, parse_constant=invalid_json_constant)


def read_config(text):
    try:
        return read_json(text)
    except json.JSONDecodeError:
        pass

    try:
        import yaml
    except ModuleNotFoundError:
        raise ValueError("use JSON-form YAML or install PyYAML") from None

    class UniqueLoader(yaml.SafeLoader):
        def construct_mapping(self, node, deep=False):
            return unique_mapping(
                (self.construct_object(key, deep=deep), self.construct_object(value, deep=deep))
                for key, value in node.value
            )

    try:
        return yaml.load(text, Loader=UniqueLoader)
    except yaml.YAMLError:
        raise ValueError("invalid YAML") from None


def require_path(path, predicate, optional=False):
    try:
        mode = path.lstat().st_mode
    except FileNotFoundError:
        if optional:
            return False
        raise ValueError("missing required file or directory") from None
    if not predicate(mode):
        raise ValueError("expected a regular path, not a symlink or special file")
    return True


def check_config_values(value):
    if isinstance(value, dict):
        for key, child in value.items():
            normalized = key.strip().lower().replace("-", "_")
            if normalized.startswith("fallback") and child not in (None, False, "", [], {}):
                raise ValueError("fallback providers and models are not allowed")
            if normalized == "api_key" or normalized.endswith("_api_key"):
                raise ValueError("paid provider API key fields are not allowed")
            check_config_values(key)
            check_config_values(child)
    elif isinstance(value, list):
        for item in value:
            check_config_values(item)
    elif isinstance(value, str) and any(
        path in value for path in ("/Users/", "/opt/homebrew/", "/Applications/")
    ):
        raise ValueError("macOS paths are not allowed")


def check_config(path):
    config = read_config(path.read_text(encoding="utf-8"))
    model = config.get("model") if isinstance(config, dict) else None
    if not isinstance(model, dict) or model.get("provider") != "openai-codex":
        raise ValueError("model.provider must be openai-codex")
    if config.get("provider", "openai-codex") != "openai-codex":
        raise ValueError("provider must be openai-codex")
    check_config_values(config)


def read_auth(path):
    auth = read_json(path.read_text(encoding="utf-8"))
    if not isinstance(auth, dict) or not auth:
        raise ValueError("expected a non-empty auth object")
    return auth


def check_jobs(path):
    data = read_json(path.read_text(encoding="utf-8"))
    jobs = data.get("jobs") if isinstance(data, dict) else data
    if not isinstance(jobs, list):
        raise ValueError("expected a list of cron jobs")
    for job in jobs:
        if not isinstance(job, dict):
            raise ValueError("expected a cron job object")
        indicators = [
            check(job[key])
            for key, check in (
                ("enabled", lambda value: value is False),
                ("paused", lambda value: value is True),
                ("disabled", lambda value: value is True),
                ("active", lambda value: value is False),
                (
                    "state",
                    lambda value: value in ("paused", "disabled")
                    or (value == "completed" and job.get("enabled") is False),
                ),
                ("status", lambda value: value in ("paused", "disabled")),
            )
            if key in job
        ]
        if not indicators or not all(indicators):
            raise ValueError("cron jobs must be explicitly paused or disabled")


def check_database(path):
    wal, journal = (path.with_name(f"{path.name}{suffix}") for suffix in ("-wal", "-journal"))
    if journal.exists() or journal.is_symlink():
        raise ValueError("SQLite rollback journal must be recovered before rehearsal")
    options = "?mode=ro"
    if not wal.exists() and not wal.is_symlink():
        options += "&immutable=1"
    with closing(sqlite3.connect(path.absolute().as_uri() + options, uri=True)) as db:
        if db.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
            raise ValueError("SQLite integrity check failed")
        if db.execute(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sessions' COLLATE NOCASE"
        ).fetchone():
            if not any(
                column[1].lower() == "turn_started_at"
                for column in db.execute("PRAGMA table_info(sessions)")
            ):
                raise ValueError("sessions.turn_started_at is missing")


def check_file(profile, directory, name, check, optional=False):
    path = directory / name
    try:
        if require_path(path, stat.S_ISREG, optional=optional):
            return check(path)
    except (OSError, sqlite3.Error, UnicodeError, RecursionError):
        raise SystemExit(f"{profile}/{name}: cannot read or validate file") from None
    except ValueError as error:
        message = "invalid JSON" if isinstance(error, json.JSONDecodeError) else str(error)
        raise SystemExit(f"{profile}/{name}: {message}") from None
    return None


def check_directory(profile, directory, optional=False):
    try:
        return require_path(directory, stat.S_ISDIR, optional=optional)
    except (OSError, ValueError):
        raise SystemExit(f"{profile}: expected a regular directory") from None


def check_profile(profile, directory, optional_auth=False):
    check_file(profile, directory, "config.yaml", check_config)
    auth = check_file(profile, directory, "auth.json", read_auth, optional=optional_auth)
    if check_directory(f"{profile}/cron", directory / "cron", optional=True):
        check_file(profile, directory, "cron/jobs.json", check_jobs, optional=True)
    check_file(profile, directory, "jobs.json", check_jobs, optional=True)
    check_file(profile, directory, "state.db", check_database, optional=True)
    return auth


def main():
    state = Path(sys.argv[1])
    check_directory("default", state)
    profiles = state / "profiles"
    check_directory("profiles", profiles)
    try:
        if any(entry.name != "homelab" for entry in profiles.iterdir()):
            raise SystemExit("profiles: only the homelab profile is allowed")
    except OSError:
        raise SystemExit("profiles: cannot inspect profile entries") from None
    homelab = profiles / "homelab"
    check_directory("homelab", homelab)
    default_auth = check_profile("default", state)
    if default_auth == check_profile("homelab", homelab, optional_auth=True):
        raise SystemExit("default and homelab auth.json must have distinct contents")


if __name__ == "__main__":
    main()
