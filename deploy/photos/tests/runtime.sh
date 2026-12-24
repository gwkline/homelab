#!/bin/sh
# Disposable Docker host only. No published ports, cluster access or real accounts.
set -eu
cd "$(dirname "$0")/.."
image() {
  awk -v prefix="$1:" '$1=="image:" && index($2,prefix)==1 {print $2; exit}' base/workloads.yaml |
    grep -E '@sha256:[0-9a-f]{64}$'
}
postgres=$(image ghcr.io/immich-app/postgres)
valkey=$(image docker.io/valkey/valkey)
immich=$(image ghcr.io/immich-app/immich-server)
server=
cache=
db=
immich_pull=
postgres_pull=
valkey_pull=
network=$(docker network create --internal "photos-$(openssl rand -hex 8)")
remove_stack() {
  for id in "${server:-}" "${cache:-}" "${db:-}"; do
    if [ -n "$id" ]; then docker rm -fv "$id" >/dev/null; fi
  done
  server=
  cache=
  db=
}
cleanup() {
  for pid in "$immich_pull" "$postgres_pull" "$valkey_pull"; do
    if [ -n "$pid" ]; then
      kill "$pid" 2>/dev/null || :
      wait "$pid" 2>/dev/null || :
    fi
  done
  if [ -n "$work" ]; then rm -rf "$work"; fi
  remove_stack
  docker network rm "$network" >/dev/null
}
work=
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
work=$(mktemp -d)
if ! docker image inspect "$immich" >/dev/null 2>&1; then
  docker pull -q "$immich" &
  immich_pull=$!
fi
if ! docker image inspect "$postgres" >/dev/null 2>&1; then
  docker pull -q "$postgres" &
  postgres_pull=$!
fi
if ! docker image inspect "$valkey" >/dev/null 2>&1; then
  docker pull -q "$valkey" &
  valkey_pull=$!
fi
create() {
  docker create --network "$network" --user 1000:1000 --cap-drop ALL \
    --security-opt no-new-privileges --log-driver none "$@"
}
ready() {
  for _ in $(seq 1 480); do
    if [ "$(docker inspect -f '{{.State.Running}}' "$1")" != true ]; then
      echo "$2 exited during startup" >&2
      return 1
    fi
    if docker exec "$1" sh -c "$3" >/dev/null 2>&1; then return; fi
    sleep 0.25
  done
  echo "$2 readiness timed out" >&2
  return 1
}

POSTGRES_PASSWORD=$(openssl rand -hex 32)
DB_PASSWORD=$(openssl rand -hex 32)
REDIS_PASSWORD=$(openssl rand -hex 32)
export POSTGRES_PASSWORD DB_PASSWORD REDIS_PASSWORD
database() {
  db=$(create --network-alias immich-db --shm-size 128m \
    --tmpfs /var/lib/postgresql:rw,uid=1000,gid=1000 \
    -e POSTGRES_PASSWORD -e POSTGRES_DB=immich -e POSTGRES_INITDB_ARGS=--data-checksums \
    -e PGDATA=/var/lib/postgresql/19/docker "$postgres")
  docker start "$db" >/dev/null
  ready "$db" PostgreSQL 'pg_isready -h 127.0.0.1 -U postgres -d immich'
  docker exec -i -e DB_PASSWORD "$db" psql -X -U postgres -d immich -v ON_ERROR_STOP=1 <<'SQL'
\getenv password DB_PASSWORD
CREATE ROLE immich_app LOGIN PASSWORD :'password';
ALTER DATABASE immich OWNER TO immich_app;
SQL
  docker cp sql "$db:/tmp/"
}
policy() {
  docker exec "$db" psql -X -U immich_app -d immich -f "/tmp/sql/$1.sql"
}

services() {
  if [ -n "$valkey_pull" ]; then
    wait "$valkey_pull"
    valkey_pull=
  fi
  cache=$(create --network-alias immich-cache --tmpfs /data:rw,uid=1000,gid=1000 \
    "$valkey" valkey-server --aclfile /tmp/users.acl --appendonly yes)
  hash=$(printf %s "$REDIS_PASSWORD" | openssl dgst -sha256 -r | cut -d' ' -f1)
  printf 'user default on #%s ~* &* +@all\n' "$hash" > "$work/users.acl"
  docker cp "$work/users.acl" "$cache:/tmp/users.acl"
  docker start "$cache" >/dev/null
  ready "$cache" Valkey 'valkey-cli ping 2>&1 | grep -q NOAUTH'

  if [ -n "$immich_pull" ]; then
    wait "$immich_pull"
    immich_pull=
  fi
  server=$(create -v /data --tmpfs /cache:rw,uid=1000,gid=1000 \
    -e DB_HOSTNAME=immich-db -e DB_DATABASE_NAME=immich -e DB_USERNAME=immich_app \
    -e DB_VECTOR_EXTENSION=vectorchord -e DB_PASSWORD -e REDIS_HOSTNAME=immich-cache \
    -e REDIS_PASSWORD -e IMMICH_CONFIG_FILE=/tmp/config.json "$immich")
  docker cp base/config.json "$server:/tmp/config.json"
  # Keep the anonymous media volume through the restart, as with a bound claim.
  docker run --rm --network none --volumes-from "$server" --user 0 --cap-drop ALL \
    --cap-add CHOWN --security-opt no-new-privileges --entrypoint chown "$immich" 1000:1000 /data
}
account=$(openssl rand -hex 24)
member_a=$(openssl rand -hex 24)
member_b=$(openssl rand -hex 24)
export account member_a member_b
exercise() {
  docker start "$server" >/dev/null
  ready "$server" Immich 'node -e "fetch(\"http://127.0.0.1:2283/api/server/ping\").then(r=>process.exit(r.ok?0:1))"'
  docker exec -i -e account -e member_a -e member_b "$server" node --input-type=module - "$1" < tests/sharing.mjs
}
# Only the synthetic server volume is mounted, with no access to the host.
media() {
  docker run --rm -i --network none --volumes-from "$server" --user 1000:1000 \
    --cap-drop ALL --security-opt no-new-privileges --entrypoint tar "$immich" -C /data "$@"
}

if [ -n "$postgres_pull" ]; then
  wait "$postgres_pull"
  postgres_pull=
fi
database
docker exec -i "$db" psql -X -U postgres -d immich -v ON_ERROR_STOP=1 <<'SQL'
CREATE EXTENSION IF NOT EXISTS vchord CASCADE;
CREATE EXTENSION IF NOT EXISTS earthdistance CASCADE;
SQL
services
exercise control
docker stop "$server" >/dev/null
policy disable-links
# Copy only synthetic cards. docker cp assigns root ownership in the container.
node ../../apps/photos/src/pilot.ts create "$work/cards"
chmod -R a+rX "$work/cards"
docker cp "$work/cards" "$server:/tmp/"
exercise restricted
policy check-links

# Freeze both sides at the same point. Keep expected IDs outside the backup.
docker stop "$server" >/dev/null
docker cp "$server:/tmp/expected.json" "$work/expected.json"
docker exec "$db" pg_dump -U postgres -Fc immich > "$work/db.dump"
media -cf - . > "$work/media.tar"
remove_stack

# Restore ownership and privileges from the dump. Never reapply the link
# restriction here, since that would conceal permissions lost in recovery.
database
docker exec -i "$db" sh -c \
  'umask 077; cat > /tmp/db.dump && pg_restore -U postgres --jobs=2 --exit-on-error -d immich /tmp/db.dump' \
  < "$work/db.dump"
policy check-links
services
media -xf - < "$work/media.tar"
docker cp "$work/cards" "$server:/tmp/"
docker cp "$work/expected.json" "$server:/tmp/expected.json"
exercise restored
policy check-links
echo "Fresh Photos stack verified from database and media archives"
