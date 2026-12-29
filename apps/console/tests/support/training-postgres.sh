#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/../../../.."
container=console-training-pg
image=ghcr.io/cloudnative-pg/postgresql:18.7-202611122305-minimal-trixie@sha256:b98ae0b74a12f20ccff32219be0e33fdd35c7e2e8e73c8bff9173f1128e167d1

case "${1:-}" in
  start)
    # The CNPG image leaves initialization to its caller and runs as UID 26.
    docker run -d --name "$container" -p 127.0.0.1:55432:5432 \
      --tmpfs /var/lib/postgresql:uid=26,mode=0700 -e POSTGRES_INITDB_ARGS=--no-sync \
      -e PGDATA=/var/lib/postgresql/data "$image" bash -ec '
        initdb -D "$PGDATA" -U postgres --auth=trust "$POSTGRES_INITDB_ARGS"
        echo "host all all samenet trust" >> "$PGDATA/pg_hba.conf"
        exec postgres -D "$PGDATA" -c listen_addresses="*"
      '
    ;;
  prepare)
    for ((attempt = 0; attempt < 60; attempt += 1)); do
      if docker exec "$container" pg_isready -h 127.0.0.1 -U postgres -q; then
        break
      fi
      sleep 1
    done
    if ((attempt == 60)); then
      docker logs "$container"
      exit 1
    fi
    psql=(docker exec -i "$container" psql -X -v ON_ERROR_STOP=1 -U postgres)
    "${psql[@]}" -d postgres \
      -c 'CREATE ROLE model_factory_console_reader NOLOGIN NOINHERIT' \
      -c 'CREATE ROLE training_test_denied LOGIN' \
      -c 'CREATE DATABASE training_integration' \
      -c 'CREATE DATABASE training_browser'
    for database in training_integration training_browser; do
      cat models/factory/migrations/001_model_factory_outcomes.sql \
        apps/console/tests/support/training-schema.sql \
        deploy/console/training-releases.sql |
        "${psql[@]}" -d "$database"
    done
    ;;
  *)
    printf 'Usage: bash %s {start|prepare}\n' "$0" >&2
    exit 2
    ;;
esac
