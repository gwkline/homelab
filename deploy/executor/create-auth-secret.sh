#!/usr/bin/env bash
# One-time bootstrap for the Executor v2 self-host auth Secret (agents ns).
#
# Creates Secret `executor-auth` with:
#   api-key        EXECUTOR_API_KEY        (48 hex chars; 32+ required)
#   encryption-key EXECUTOR_ENCRYPTION_KEY (64 hex chars)
#
# Values are generated locally and written straight into the cluster through
# temp files: they never appear in command lines, tool output or this repo.
# The script is idempotent-guarded: once the Secret exists it refuses to run,
# because rotating EXECUTOR_ENCRYPTION_KEY silently makes every stored OAuth
# credential undecryptable. If this Secret is ever migrated to 1Password, the
# vault item's values MUST match these exactly (ESO's first sync would
# overwrite the Secret).
set -euo pipefail
NS="${1:-agents}"

if kubectl get secret executor-auth -n "$NS" >/dev/null 2>&1; then
  echo "executor-auth already exists in $NS - not regenerating" >&2
  echo "(rotating the encryption key makes stored credentials undecryptable)" >&2
  exit 0
fi

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
# printf, NOT redirection: openssl appends a trailing newline that lands in
# the Secret byte-for-byte and fails the app's key validation.
printf '%s' "$(openssl rand -hex 24)" >"$TMP/api-key"
printf '%s' "$(openssl rand -hex 32)" >"$TMP/encryption-key"

# Plain `create` (not apply): the secrets-inventory contract expects no
# last-applied-configuration annotation on Secrets.
kubectl create secret generic executor-auth -n "$NS" \
  --from-file=api-key="$TMP/api-key" \
  --from-file=encryption-key="$TMP/encryption-key"
echo "created Secret executor-auth in $NS (values not printed)"
