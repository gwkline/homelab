import json
import re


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


def check_jobs(path):
    data = read_json(path.read_text(encoding="utf-8"))
    jobs = data.get("jobs") if isinstance(data, dict) else data
    if not isinstance(jobs, list):
        raise ValueError("expected a list of cron jobs")
    not_paused = 0
    for job in jobs:
        if not isinstance(job, dict):
            raise ValueError("expected a cron job object")
        if any(key in job and not isinstance(job[key], bool) for key in ("enabled", "paused", "disabled", "active")):
            raise ValueError("expected boolean cron job flags")
        if any(key in job and not isinstance(job[key], str) for key in ("state", "status")):
            raise ValueError("expected text cron job states")
        if (
            job.get("enabled") is not False
            or job.get("paused", True) is not True
            or job.get("disabled", True) is not True
            or job.get("active", False) is not False
            or job.get("state", "paused") not in ("paused", "disabled", "completed")
            or job.get("status", "paused") not in ("paused", "disabled")
        ):
            not_paused += 1
    return len(jobs), not_paused


def check_session_schema(connection):
    if connection.execute(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sessions' COLLATE NOCASE"
    ).fetchone():
        if not any(
            column[1].lower() == "turn_started_at"
            for column in connection.execute("PRAGMA table_info(sessions)")
        ):
            raise ValueError("sessions.turn_started_at is missing")
