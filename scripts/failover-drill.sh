#!/bin/sh
set -eu

if [ -z "${KUBECONFIG:-}" ] || [ ! -f "$KUBECONFIG" ] || [ ! -r "$KUBECONFIG" ]; then
  echo 'FAIL: set KUBECONFIG explicitly to a readable kubeconfig file for the intended cluster' >&2
  exit 2
fi

exec python3 "$(dirname "$0")/lib/failover-drill.py" "$@"
