import json
from urllib.request import urlopen


with urlopen("http://127.0.0.1:9120/api/status", timeout=3) as response:
    status = json.load(response)
if (
    status.get("gateway_running") is not True
    or status.get("auth_required") is not True
    or "session-token" not in status.get("auth_providers", [])
):
    raise SystemExit("Gateway or Webapp session-token authentication is not ready")
