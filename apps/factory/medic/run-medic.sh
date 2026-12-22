#!/bin/sh
set -eu

if [ -f /app/apps/factory/medic/main.ts ]; then
  exec node /app/apps/factory/medic/main.ts
fi

exec node "$(dirname -- "$0")/main.ts"
