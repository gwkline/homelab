import argparse
import json
import os
import re
import sqlite3
import stat
from contextlib import closing
from pathlib import Path


CODEX_PROVIDER = "openai-codex"
OPENCODE_PROVIDER = "opencode-go"
OPENCODE_ENDPOINT = "https://opencode.ai/zen/go/v1"
OPENCODE_SOURCE = "env:OPENCODE_GO_API_KEY"
CODEX_ENDPOINT = "https://chatgpt.com/backend-api/codex"
PROFILES = {"default", "homelab"}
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


def read_activation_manifest(path):
    manifest = read_json(path.read_text(encoding="utf-8"))
    if not isinstance(manifest, dict) or set(manifest) != {
        "version", "cutover_id", "legacy_consumers_stopped", "profiles",
    }:
        raise ValueError("expected activation manifest fields: version, cutover_id, legacy_consumers_stopped, profiles")
    if type(manifest["version"]) is not int or manifest["version"] != 1:
        raise ValueError("activation manifest version must be integer 1")
    cutover_id = manifest["cutover_id"]
    if not isinstance(cutover_id, str) or not cutover_id or cutover_id != cutover_id.strip():
        raise ValueError("cutover_id must be a non-empty trimmed string")
    if manifest["legacy_consumers_stopped"] is not True:
        raise ValueError("legacy_consumers_stopped must be true")
    profiles = manifest["profiles"]
    if not isinstance(profiles, dict) or set(profiles) - PROFILES:
        raise ValueError("activation profiles may contain only default and homelab")
    for policy in profiles.values():
        if not isinstance(policy, dict) or set(policy) - {"allow_active_cron_ids", "allow_mcp_tokens"}:
            raise ValueError("unexpected activation profile fields")
        ids = policy.get("allow_active_cron_ids", [])
        if (
            not isinstance(ids, list)
            or any(
                not isinstance(job_id, str) or not job_id or job_id != job_id.strip()
                for job_id in ids
            )
            or len(ids) != len(set(ids))
        ):
            raise ValueError("allow_active_cron_ids must be a list of unique non-empty trimmed strings")
        if not isinstance(policy.get("allow_mcp_tokens", False), bool):
            raise ValueError("allow_mcp_tokens must be boolean")
    return manifest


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


def without_opencode_env(auth):
    """Drop the reviewed OpenCode Go entry Hermes records for its environment key; nothing else."""
    pool = auth.get("credential_pool")
    if not isinstance(pool, dict) or OPENCODE_PROVIDER not in pool:
        return auth
    entries = pool[OPENCODE_PROVIDER]
    if not isinstance(entries, list) or any(
        not isinstance(entry, dict)
        or entry.get("source") != OPENCODE_SOURCE
        or entry.get("base_url") != OPENCODE_ENDPOINT
        or any(entry.get(field) for field in ("access_token", "refresh_token", "api_key"))
        for entry in entries
    ):
        raise ValueError("opencode-go must come only from its environment key")
    rest = {name: value for name, value in pool.items() if name != OPENCODE_PROVIDER}
    return {**auth, "credential_pool": rest}


def read_auth(path, optional=False):
    original = read_json(path.read_text(encoding="utf-8"))
    if not isinstance(original, dict) or not original:
        raise ValueError("expected a non-empty auth object")
    auth = without_opencode_env(original)
    pool = auth.get("credential_pool")
    if (
        optional
        and auth is not original
        and not pool
        and not auth.get("providers")
        and not auth.get("provider")
        and not auth.get("active_provider")
    ):
        check_auth_values(auth, allow_empty_providers=True)
        return original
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
    return original


def check_jobs(path, allowed_ids, seen_ids, active_ids):
    data = read_json(path.read_text(encoding="utf-8"))
    jobs = data.get("jobs") if isinstance(data, dict) else data
    if not isinstance(jobs, list):
        raise ValueError("expected a list of cron jobs")
    for job in jobs:
        if not isinstance(job, dict):
            raise ValueError("expected a cron job object")
        paused = (
            job.get("enabled") is False
            and job.get("paused", True) is True
            and job.get("disabled", True) is True
            and job.get("active", False) is False
            and job.get("state", "paused") in ("paused", "disabled", "completed")
            and job.get("status", "paused") in ("paused", "disabled")
        )
        if allowed_ids is None:
            if not paused:
                raise ValueError("cron jobs must be explicitly paused or disabled")
            continue
        job_id = job.get("id")
        has_id = isinstance(job_id, str) and bool(job_id)
        if has_id:
            if job_id in seen_ids:
                raise ValueError("duplicate cron job ID within profile")
            seen_ids.add(job_id)
        if not paused:
            if not has_id or job_id not in allowed_ids:
                raise ValueError("active cron jobs must have a reviewed ID")
            if job_id in active_ids:
                raise ValueError("duplicate active cron job ID across profiles")
            active_ids.add(job_id)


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


def check_mcp_tokens(profile, directory, allowed):
    def fail_walk(_error):
        raise SystemExit(f"{profile}: cannot inspect for mcp-tokens") from None

    store = directory / "mcp-tokens"
    if allowed:
        try:
            require_path(store, stat.S_ISDIR, optional=True)
        except (OSError, ValueError):
            raise SystemExit(f"{profile}: mcp-tokens must be a regular directory") from None

    for root, dirs, files in os.walk(directory, onerror=fail_walk):
        location = Path(root)
        if (not allowed or location != directory) and ("mcp-tokens" in dirs or "mcp-tokens" in files):
            raise SystemExit(f"{profile}: mcp-tokens credential stores are not allowed")
        if allowed and (location == store or store in location.parents):
            if any((location / name).is_symlink() for name in (*dirs, *files)):
                raise SystemExit(f"{profile}: symlinks are not allowed inside mcp-tokens")
        if profile == "default" and location == directory and "profiles" in dirs:
            dirs.remove("profiles")


def check_profile(profile, directory, activation, active_ids, optional_auth=False):
    check_mcp_tokens(profile, directory, activation is not None and activation.get("allow_mcp_tokens", False))
    check_file(profile, directory, "config.yaml", check_config)
    auth = check_file(profile, directory, "auth.json", lambda path: read_auth(path, optional_auth), optional=optional_auth)
    allowed_ids = None if activation is None else set(activation.get("allow_active_cron_ids", []))
    seen_ids = set()

    def check_profile_jobs(path):
        check_jobs(path, allowed_ids, seen_ids, active_ids)

    if check_directory(f"{profile}/cron", directory / "cron", optional=True):
        check_file(profile, directory, "cron/jobs.json", check_profile_jobs, optional=True)
    check_file(profile, directory, "jobs.json", check_profile_jobs, optional=True)
    check_file(profile, directory, "state.db", check_database, optional=True)
    return auth


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("state", type=Path)
    parser.add_argument("--activation-manifest", type=Path)
    parser.add_argument("--expected-cutover-id")
    args = parser.parse_args()
    state = args.state
    activation = None
    if args.activation_manifest is not None:
        expected = args.expected_cutover_id
        if not expected or expected != expected.strip():
            raise SystemExit("activation: --expected-cutover-id must be a non-empty trimmed string")
        path = args.activation_manifest
        manifest = check_file("activation", path.parent, path.name, read_activation_manifest)
        if manifest["cutover_id"] != expected:
            raise SystemExit("activation: manifest cutover_id does not match the expected cutover")
        activation = manifest["profiles"]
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
    active_ids = set()
    default_policy = None if activation is None else activation.get("default", {})
    homelab_policy = None if activation is None else activation.get("homelab", {})
    default_auth = check_profile("default", state, default_policy, active_ids)
    if default_auth == check_profile("homelab", homelab, homelab_policy, active_ids, optional_auth=True):
        raise SystemExit("default and homelab auth.json must have distinct contents")


if __name__ == "__main__":
    main()
