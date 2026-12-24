#!/usr/bin/env bash
# Repo static checks; CI's `validate` job runs this.
# Usage: ./scripts/verify.sh
set -euo pipefail

exec node "$(dirname "$0")/ci/verify.ts" "$@"
