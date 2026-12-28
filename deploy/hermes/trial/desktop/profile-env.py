import os
import sys
from pathlib import Path


output = Path(sys.argv[1])
os.umask(0o077)


def write_profile(profile, keys):
    values = {}
    for key in keys:
        value = os.getenv(f"{profile.upper()}_{key}")
        if value is None:
            continue
        if not value.strip() or any(part in value for part in ("\r", "\n", "${")):
            raise SystemExit(f"Invalid value format for {profile}/{key}")
        values[key] = value
    if "GITHUB_TOKEN" in values:
        values["GH_TOKEN"] = values["GITHUB_TOKEN"]
    if "API_SERVER_KEY" in values:
        values.update(API_SERVER_ENABLED="true", API_SERVER_HOST="0.0.0.0")
    with (output / profile).open("w", encoding="utf-8") as env:
        for key, value in values.items():
            quoted = value.replace("\\", "\\\\").replace("'", "\\'")
            env.write(f"{key}='{quoted}'\n")


common = ("OPENROUTER_API_KEY", "ANTHROPIC_API_KEY", "OPENAI_API_KEY", "GITHUB_TOKEN")
write_profile("default", (*common, "DISCORD_BOT_TOKEN", "API_SERVER_KEY"))
write_profile("homelab", (*common, "PHOTON_PROJECT_ID", "PHOTON_PROJECT_SECRET"))
