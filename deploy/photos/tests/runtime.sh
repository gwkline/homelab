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
network=$(docker network create --internal "photos-$(openssl rand -hex 8)")
cleanup() {
  if [ -n "$work" ]; then rm -rf "$work"; fi
  for id in "${server:-}" "${cache:-}" "${db:-}"; do
    if [ -n "$id" ]; then docker rm -fv "$id" >/dev/null; fi
  done
  docker network rm "$network" >/dev/null
}
work=
trap cleanup EXIT
work=$(mktemp -d)
create() {
  docker create --network "$network" --user 1000:1000 --cap-drop ALL \
    --security-opt no-new-privileges --log-driver none "$@"
}
ready() {
  for _ in $(seq 1 60); do
    if [ "$(docker inspect -f '{{.State.Running}}' "$1")" != true ]; then
      echo "$2 exited during startup" >&2
      return 1
    fi
    if docker exec "$1" sh -c "$3" >/dev/null 2>&1; then return; fi
    sleep 2
  done
  echo "$2 readiness timed out" >&2
  return 1
}

POSTGRES_PASSWORD=$(openssl rand -hex 32)
DB_PASSWORD=$(openssl rand -hex 32)
REDIS_PASSWORD=$(openssl rand -hex 32)
export POSTGRES_PASSWORD DB_PASSWORD REDIS_PASSWORD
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
CREATE EXTENSION IF NOT EXISTS vchord CASCADE;
CREATE EXTENSION IF NOT EXISTS earthdistance CASCADE;
SQL
docker cp sql "$db:/tmp/"
policy() {
  docker exec "$db" psql -X -U immich_app -d immich -f "/tmp/sql/$1.sql"
}

cache=$(create --network-alias immich-cache --tmpfs /data:rw,uid=1000,gid=1000 \
  "$valkey" valkey-server --aclfile /tmp/users.acl --appendonly yes)
hash=$(printf %s "$REDIS_PASSWORD" | openssl dgst -sha256 -r | cut -d' ' -f1)
printf 'user default on #%s ~* &* +@all\n' "$hash" > "$work/users.acl"
docker cp "$work/users.acl" "$cache:/tmp/users.acl"
docker start "$cache" >/dev/null
ready "$cache" Valkey 'valkey-cli ping 2>&1 | grep -q NOAUTH'

server=$(create -v /data --tmpfs /cache:rw,uid=1000,gid=1000 \
  -e DB_HOSTNAME=immich-db -e DB_DATABASE_NAME=immich -e DB_USERNAME=immich_app \
  -e DB_VECTOR_EXTENSION=vectorchord -e DB_PASSWORD -e REDIS_HOSTNAME=immich-cache \
  -e REDIS_PASSWORD -e IMMICH_CONFIG_FILE=/tmp/config.json "$immich")
docker cp base/config.json "$server:/tmp/config.json"
# Keep the anonymous media volume through the restart, as with a bound claim.
docker run --rm --network none --volumes-from "$server" --user 0 --cap-drop ALL \
  --cap-add CHOWN --security-opt no-new-privileges --entrypoint chown "$immich" 1000:1000 /data
account=$(openssl rand -hex 24)
export account
exercise() {
  docker start "$server" >/dev/null
  ready "$server" Immich 'node -e "fetch(\"http://127.0.0.1:2283/api/server/ping\").then(r=>process.exit(r.ok?0:1))"'
  docker exec -i -e account "$server" node --input-type=module - "$1" < tests/sharing.mjs
}
exercise control
docker stop "$server" >/dev/null
policy disable-links
# Copy only synthetic cards. docker cp assigns root ownership in the container.
python3 ../../apps/photos/pilot.py create "$work/cards"
chmod -R a+rX "$work/cards"
docker cp "$work/cards" "$server:/tmp/"
exercise restricted
policy check-links
