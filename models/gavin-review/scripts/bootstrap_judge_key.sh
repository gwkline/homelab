#!/bin/bash
# One-time (Gavin's Mac): resolve the opencode-go API key used by the local
# Hermes agent and store it in a mode-600 env file OUTSIDE the repo. The judge
# (evals/judge.py) sources it via eval.py. The key itself is never printed,
# never committed.
set -euo pipefail

GAVIN_REVIEW_LOCAL="${GAVIN_REVIEW_LOCAL:-/Users/gkline/git-dev/gavin-review-local}"
OUT="$GAVIN_REVIEW_LOCAL/config/.judge_env"

WORKER_PID="$(pgrep -f 'python3 -m agent.managed_worker' | head -n 1 || true)"
if [ -z "$WORKER_PID" ]; then
  echo "no running agent worker process found; set OPENCODE_GO_API_KEY manually" >&2
  exit 1
fi
umask 077
mkdir -p "$(dirname "$OUT")"
ps eww "$WORKER_PID" | tr ' ' '\n' | grep -m1 '^OPENCODE_GO_API_KEY=' > "$OUT"
chmod 600 "$OUT"
echo "judge key stored at $OUT ($(wc -c < "$OUT") bytes, mode 600)"
