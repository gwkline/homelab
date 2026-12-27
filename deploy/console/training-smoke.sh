#!/usr/bin/env bash
set -euo pipefail

: "${CONSOLE_TRAINING_DATABASE_URL:?Set the read-only database connection}"
: "${CONSOLE_TRAINING_HEALTH_URL:?Set the classifier readiness URL}"

export PGDATABASE="$CONSOLE_TRAINING_DATABASE_URL"
export PGCONNECT_TIMEOUT=5
export PGOPTIONS='-c default_transaction_read_only=on -c statement_timeout=5000'
if ! aggregate="$(psql -XAt -v ON_ERROR_STOP=1 2>/dev/null <<'SQL'
SELECT data->>'currentVersion'
FROM model_reconciliation_runs
WHERE task_id = 'email-classifier' AND mode = 'live'
ORDER BY completed_at DESC, run_id DESC LIMIT 1;
SQL
)"; then
  echo 'Could not read email aggregate version.' >&2
  exit 1
fi
serving="$(curl -fsS --max-time 5 "$CONSOLE_TRAINING_HEALTH_URL" |
  jq -er 'select(.ok == true) | .model_version | select(type == "string" and length > 0)')"
if [[ -z "$aggregate" || "$aggregate" != "$serving" ]]; then
  echo 'Email aggregate version does not match healthy serving.' >&2
  exit 1
fi
echo 'Email aggregate version matches healthy serving.'
