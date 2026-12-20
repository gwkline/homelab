#!/bin/sh
# Only use a fresh, socket-only PostgreSQL instance in a private directory.
set -eu
cd "$(dirname "$0")/../../.."
if ! command -v initdb >/dev/null && command -v pg_config >/dev/null; then
  PATH="$(pg_config --bindir):$PATH"
fi
for program in initdb pg_ctl psql; do
  if ! command -v "$program" >/dev/null; then
    echo "SKIP: install PostgreSQL server tools for the disposable Photos permission test"
    exit 0
  fi
done
work=$(mktemp -d /tmp/photos-pg.XXXXXXXX)
cleanup() {
  if [ -f "$work/db/postmaster.pid" ]; then
    env -i PATH="$PATH" pg_ctl -D "$work/db" -m immediate -w stop >/dev/null
  fi
  rm -rf "$work"
}
trap cleanup EXIT
env -i PATH="$PATH" initdb --no-locale --encoding=UTF8 -D "$work/db" -U postgres --auth-local=trust --auth-host=reject >/dev/null
env -i PATH="$PATH" pg_ctl -D "$work/db" -l "$work/log" -o "-c listen_addresses='' -k $work" -w start >/dev/null
query() {
  env -i PATH="$PATH" psql -X -h "$work" -v ON_ERROR_STOP=1 "$@"
}
app() { query -U immich_app -d immich "$@"; }
reject() {
  if app "$@" >"$work/result" 2>&1; then
    echo 'Unexpected success in Photos link policy test' >&2
    exit 1
  fi
}
query -U postgres -d postgres <<'SQL'
CREATE ROLE immich_app LOGIN;
CREATE DATABASE immich OWNER immich_app;
SQL
app <<'SQL'
CREATE TABLE shared_link (id integer PRIMARY KEY);
CREATE TABLE album_user (id integer PRIMARY KEY);
INSERT INTO shared_link VALUES (1);
SQL
policy=deploy/photos/sql/disable-links.sql
check=deploy/photos/sql/check-links.sql
reject -f "$policy"
test "$(app -Atc 'SELECT count(*) FROM shared_link')" = 1
app -c 'DELETE FROM shared_link'
reject -f "$check"
app -c 'GRANT INSERT ON shared_link TO PUBLIC'
reject -f "$policy"
app -c 'REVOKE INSERT ON shared_link FROM PUBLIC'
reject -f "$check"
query -U postgres -d immich -c 'CREATE ROLE extra; GRANT extra TO immich_app'
app -c 'GRANT INSERT (id) ON shared_link TO extra'
reject -f "$policy"
app -c 'REVOKE INSERT (id) ON shared_link FROM extra'
app -f "$policy"
app -f "$policy"
app -f "$check"
reject -c 'INSERT INTO shared_link VALUES (2)'
grep -q 'permission denied for table shared_link' "$work/result"
app -c 'INSERT INTO album_user VALUES (1)'
test "$(app -Atc 'SELECT count(*) FROM album_user')" = 1
app -c 'GRANT INSERT ON shared_link TO immich_app'
reject -f "$check"
echo "Photos public link permission check passed"
