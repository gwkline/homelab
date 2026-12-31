import json
import os
import re
import sqlite3
import stat
import sys
from contextlib import closing
from pathlib import Path


CODEX_PROVIDER = "openai-codex"
CODEX_ENDPOINT = "https://chatgpt.com/backend-api/codex"
EMPTY_SETTINGS = (None, False, "", [], {})
MODEL_SECTIONS = {"model", "auxiliary", "compression"}
ENDPOINT_SETTINGS = {"base_url", "api_base", "endpoint", "url"}
PAID_HOST = re.compile(
    r"(?<![\w-])(?:openrouter\.ai|api\.anthropic\.com|api\.openai\.com|"
    r"openai\.azure\.com|(?:generativelanguage|aiplatform)\.googleapis\.com|"
    r"api\.(?:deepseek\.com|groq\.com|together\.xyz|x\.ai|mistral\.ai|cohere\.com))"
    r"(?![\w-]|\.[\w-])",
    re.IGNORECASE,
)
MACOS_PATH = re.compile(r"/(?:Users|opt/homebrew|Applications|Library|Volumes)/", re.IGNORECASE)
MACOS_TOOL = re.compile(
    r"\b(?:launchctl|osascript|pbcopy|pbpaste|security\s+find-generic-password)\b",
    re.IGNORECASE,
)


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


def normalize_key(key):
    return key.strip().lower().replace("-", "_")


def check_subscription_field(key, value):
    if key == "api_key" or key.endswith("_api_key"):
        raise ValueError("paid provider API key fields are not allowed")
    if (key == "provider" or key.endswith("_provider")) and value != CODEX_PROVIDER:
        raise ValueError("provider must be openai-codex")


def check_config_values(value, model_routing=False, path=()):
    if isinstance(value, dict):
        for key, child in value.items():
            normalized = normalize_key(key)
            child_path = (*path, key)
            if (
                "fallback" in normalized
                and child not in EMPTY_SETTINGS
                and (child_path, child) != (("security", "approval", "transport_fallback"), "deny")
            ):
                raise ValueError("fallback providers and models are not allowed")
            if (child_path, child) != (("tts", "provider"), "kittentts"):
                check_subscription_field(normalized, child)
            if child_path == ("model", "base_url"):
                if child not in (CODEX_ENDPOINT, f"{CODEX_ENDPOINT}/"):
                    raise ValueError("model endpoint overrides are not allowed")
            elif (
                (model_routing and normalized in ENDPOINT_SETTINGS
                 or not path and normalized in {"base_url", "api_base"})
                and child not in EMPTY_SETTINGS
            ):
                raise ValueError("model endpoint overrides are not allowed")
            check_config_values(key)
            check_config_values(child, model_routing or (not path and normalized in MODEL_SECTIONS), child_path)
    elif isinstance(value, list):
        for index, item in enumerate(value):
            check_config_values(item, model_routing, (*path, index))
    elif isinstance(value, str):
        if PAID_HOST.search(value):
            raise ValueError("paid provider endpoints are not allowed")
        if MACOS_PATH.search(value):
            raise ValueError("macOS paths are not allowed")
        if MACOS_TOOL.search(value):
            raise ValueError("macOS tools are not allowed")


def check_config(path):
    config = read_config(path.read_text(encoding="utf-8"))
    model = config.get("model") if isinstance(config, dict) else None
    if not isinstance(model, dict) or model.get("provider") != CODEX_PROVIDER:
        raise ValueError("model.provider must be openai-codex")
    check_config_values(config)


def check_auth_values(value, allow_empty_providers=False):
    if isinstance(value, dict):
        for key, child in value.items():
            normalized = normalize_key(key)
            check_subscription_field(normalized, child)
            if normalized == "providers" and (
                not isinstance(child, dict)
                or (set(child) != {CODEX_PROVIDER} and not (allow_empty_providers and not child))
            ):
                raise ValueError("auth providers must contain only openai-codex")
            if normalized == "credential_pool" and (
                not isinstance(child, dict) or set(child) - {CODEX_PROVIDER}
            ):
                raise ValueError("auth credential pool must contain only openai-codex")
            check_auth_values(child)
    elif isinstance(value, list):
        for item in value:
            check_auth_values(item)


def read_auth(path):
    auth = read_json(path.read_text(encoding="utf-8"))
    if not isinstance(auth, dict) or not auth:
        raise ValueError("expected a non-empty auth object")
    pool = auth.get("credential_pool")
    entries = pool.get(CODEX_PROVIDER) if isinstance(pool, dict) else None
    has_codex_pool = isinstance(entries, list) and bool(entries)
    check_auth_values(auth, allow_empty_providers=has_codex_pool)
    if (
        auth.get("active_provider") != CODEX_PROVIDER
        and auth.get("provider") != CODEX_PROVIDER
        and not auth.get("providers")
        and not has_codex_pool
    ):
        raise ValueError("expected openai-codex auth")
    return auth


def check_jobs(path):
    data = read_json(path.read_text(encoding="utf-8"))
    jobs = data.get("jobs") if isinstance(data, dict) else data
    if not isinstance(jobs, list):
        raise ValueError("expected a list of cron jobs")
    for job in jobs:
        if not isinstance(job, dict):
            raise ValueError("expected a cron job object")
        if (
            job.get("enabled") is not False
            or job.get("paused", True) is not True
            or job.get("disabled", True) is not True
            or job.get("active", False) is not False
            or job.get("state", "paused") not in ("paused", "disabled", "completed")
            or job.get("status", "paused") not in ("paused", "disabled")
        ):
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


def check_mcp_tokens(profile, directory):
    def fail_walk(_error):
        raise SystemExit(f"{profile}: cannot inspect for mcp-tokens") from None

    for root, dirs, files in os.walk(directory, onerror=fail_walk):
        if "mcp-tokens" in dirs or "mcp-tokens" in files:
            raise SystemExit(f"{profile}: mcp-tokens credential stores are not allowed")
        if profile == "default" and Path(root) == directory and "profiles" in dirs:
            dirs.remove("profiles")


def check_profile(profile, directory, optional_auth=False):
    check_mcp_tokens(profile, directory)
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
