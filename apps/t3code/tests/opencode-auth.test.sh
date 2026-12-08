#!/bin/sh
# Fixture test for apps/t3code/opencode-auth.sh:
#   - an empty/absent key writes nothing and leaves existing auth untouched
#   - a key writes valid auth.json: {"opencode":{"type":"api","key":<key>}}
#   - JSON-significant characters (backslash, double quote) survive the write
#   - the file is mode 600
set -eu

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
. "$SCRIPT_DIR/../opencode-auth.sh"

die() {
  echo "FAIL: $1" >&2
  exit 1
}
command -v python3 >/dev/null 2>&1 || {
  echo "SKIP: python3 not available"
  exit 0
}

FIX="$(mktemp -d)"
cleanup() { rm -rf "$FIX"; }
trap cleanup EXIT

# 1) empty key: no write, no directory created
HOME="$FIX/empty" install_opencode_auth ""
[ ! -e "$FIX/empty/.local/share/opencode" ] || die "empty key created the auth dir"

# 2) real key: shape, content, permissions
HOME="$FIX/real" install_opencode_auth "sk-opencode-test-1234"
AUTH="$FIX/real/.local/share/opencode/auth.json"
[ -f "$AUTH" ] || die "auth.json not written"
PERMS=$(stat -c '%a' "$AUTH" 2>/dev/null || stat -f '%Lp' "$AUTH")
[ "$PERMS" = "600" ] || die "auth.json mode is $PERMS, want 600"
python3 - "$AUTH" <<'PY' || die "auth.json shape"
import json, sys
with open(sys.argv[1]) as f:
    d = json.load(f)
assert d == {"opencode": {"type": "api", "key": "sk-opencode-test-1234"}}, d
PY

# 3) JSON-significant characters round-trip
HOME="$FIX/quote" install_opencode_auth 'we"ird\key'
python3 - "$FIX/quote/.local/share/opencode/auth.json" <<'PY' || die "quoted key round-trip"
import json, sys
with open(sys.argv[1]) as f:
    d = json.load(f)
assert d["opencode"]["key"] == 'we"ird\\key', d
PY

# 4) existing auth stays untouched when the key is absent
mkdir -p "$FIX/keep/.local/share/opencode"
printf '{"someone":{"type":"oauth"}}\n' > "$FIX/keep/.local/share/opencode/auth.json"
BEFORE=$(cat "$FIX/keep/.local/share/opencode/auth.json")
HOME="$FIX/keep" install_opencode_auth ""
AFTER=$(cat "$FIX/keep/.local/share/opencode/auth.json")
[ "$BEFORE" = "$AFTER" ] || die "empty key overwrote existing auth"

echo "PASS: opencode-auth"
