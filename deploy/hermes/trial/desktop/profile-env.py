import os
import sys
from pathlib import Path


output = Path(sys.argv[1])
os.umask(0o077)


def profile_values(profile, keys):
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
    return values


def write_profile(profile, values):
    with (output / profile).open("w", encoding="utf-8") as env:
        for key, value in values.items():
            quoted = value.replace("\\", "\\\\").replace("'", "\\'")
            env.write(f"{key}='{quoted}'\n")


for prefix in ("", "DEFAULT_", "HOMELAB_"):
    for key in ("OPENROUTER_API_KEY", "ANTHROPIC_API_KEY", "OPENAI_API_KEY"):
        if prefix + key in os.environ:
            raise SystemExit(f"Paid provider environment variable is not allowed: {prefix}{key}")

common = ("OPENCODE_GO_API_KEY", "GITHUB_TOKEN", "DISCORD_BOT_TOKEN", "DISCORD_ALLOWED_USERS", "DISCORD_HOME_CHANNEL")
photon_keys = (
    "PHOTON_PROJECT_ID", "PHOTON_PROJECT_SECRET",
    "PHOTON_ALLOWED_USERS", "PHOTON_HOME_CHANNEL",
)
profile_keys = {
    "default": (*common, "API_SERVER_KEY"),
    "homelab": common,
}
photon_profile = os.getenv("PHOTON_PROFILE", "default")
if photon_profile not in profile_keys:
    raise SystemExit("PHOTON_PROFILE must be default or homelab")

photon_profiles = [
    profile for profile in profile_keys
    if any(f"{profile.upper()}_{key}" in os.environ for key in photon_keys)
]
if len(photon_profiles) > 1:
    raise SystemExit("Photon settings must not be supplied for both profiles")
if photon_profiles and photon_profiles != [photon_profile]:
    raise SystemExit("Photon settings must match PHOTON_PROFILE")

values_by_profile = {
    profile: profile_values(profile, (*keys, *photon_keys) if profile == photon_profile else keys)
    for profile, keys in profile_keys.items()
}
if photon_profiles:
    photon_values = values_by_profile[photon_profile]
    if "PHOTON_ALLOWED_USERS" not in photon_values:
        raise SystemExit("Photon requires PHOTON_ALLOWED_USERS")
    if not all(key in photon_values for key in ("PHOTON_PROJECT_ID", "PHOTON_PROJECT_SECRET")):
        raise SystemExit("Photon requires both project credentials")

for profile, values in values_by_profile.items():
    if not values.get('DISCORD_ALLOWED_USERS','').isdigit() or not values.get('DISCORD_BOT_TOKEN'):
        raise SystemExit('Missing scoped Discord credentials')
    if values_by_profile['default']['DISCORD_BOT_TOKEN'] == values_by_profile['homelab'].get('DISCORD_BOT_TOKEN'):
        raise SystemExit('Discord identity collision')
    if profile=='default' and (not all(values.get(k) for k in photon_keys) or not values.get('DISCORD_HOME_CHANNEL')):
        raise SystemExit('Default profile bindings incomplete')
    write_profile(profile, values)