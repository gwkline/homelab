#!/bin/sh
# Fixture test for apps/t3code/agent-state.sh:
#   - restore copies the PVC state in, skips excluded names, keeps image files
#   - save mirrors new files and deletions (a logout persists), keeps excluded
#     names container-local and drops copies older syncs left on the PVC
#   - session transcripts (claude projects/, codex sessions/) persist, since
#     T3 Code threads resume from them
#   - a live WAL-mode SQLite database with an open writer is saved through the
#     backup API: the copy passes integrity_check, holds every committed row,
#     and has no -wal/-shm beside it; a deleted database leaves the PVC too
set -eu

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
. "$SCRIPT_DIR/../agent-state.sh"

die() {
  echo "FAIL: $1" >&2
  exit 1
}
FIX="$(mktemp -d "${TMPDIR:-/tmp}/agent-state-test.XXXXXXXX")"
WRITER=''
cleanup() {
  if [ -s "$FIX/server-ready" ]; then
    kill "$(cat "$FIX/server-ready")" 2>/dev/null || true
  fi
  [ -z "$WRITER" ] || kill "$WRITER" 2>/dev/null || true
  rm -rf "$FIX"
}
trap cleanup EXIT
REPO="$(cd "$SCRIPT_DIR/../../.." && pwd)"
AGENT_STATE_ENTRYPOINT="$FIX/agent-state.mjs"
"$REPO/node_modules/.bin/esbuild" "$REPO/tools/t3code/agent-state-cli.ts" \
  --bundle --platform=node --target=node24 --format=esm --outfile="$AGENT_STATE_ENTRYPOINT"

HOME_DIR="$FIX/home"
STATE="$FIX/state"
AGENT_STATE_LOCK="$FIX/lock"
AGENT_STATE_SQLITE_CACHE="$FIX/sqlite-cache"
export AGENT_STATE_SQLITE_CACHE

# --- first boot -----------------------------------------------------------
mkdir "$HOME_DIR"
agent_state_restore "$HOME_DIR" "$STATE" || die "restore on empty work volume failed"
agent_state_save "$HOME_DIR" "$STATE" || die "save with no agent state failed"
[ ! -e "$STATE" ] || die "empty save unexpectedly populated the PVC"
[ ! -e "$AGENT_STATE_LOCK" ] || die "empty save left its lock"

# --- restore ---------------------------------------------------------------
mkdir -p "$STATE/.claude/projects/p" "$STATE/.claude/shell-snapshots" "$STATE/opencode/share/log" "$HOME_DIR/.claude"
echo creds >"$STATE/.claude/.credentials.json"
echo transcript >"$STATE/.claude/projects/p/s.jsonl"
echo snap >"$STATE/.claude/shell-snapshots/x.sh"
echo old-log >"$STATE/opencode/share/log/x.log"
echo image-default >"$HOME_DIR/.claude/settings.json"
agent_state_restore "$HOME_DIR" "$STATE" || die "restore failed"
[ -f "$HOME_DIR/.claude/.credentials.json" ] || die "restore missed credentials"
[ -f "$HOME_DIR/.claude/projects/p/s.jsonl" ] || die "restore missed a claude session transcript"
[ ! -e "$HOME_DIR/.claude/shell-snapshots" ] || die "restore copied an excluded dir"
[ ! -e "$HOME_DIR/.local/share/opencode/log" ] || die "restore copied opencode logs"
[ -f "$HOME_DIR/.claude/settings.json" ] || die "restore removed an image file"

# --- save: new files, deletions, excludes ----------------------------------
echo new >"$HOME_DIR/.claude/settings.local.json"
mkdir -p "$HOME_DIR/.claude/projects/q" "$HOME_DIR/.claude/statsig" "$HOME_DIR/.codex/log" "$HOME_DIR/.codex/sessions"
echo t >"$HOME_DIR/.claude/projects/q/s.jsonl"
echo s >"$HOME_DIR/.claude/statsig/cache"
echo l >"$HOME_DIR/.codex/log/codex.log"
echo r >"$HOME_DIR/.codex/sessions/rollout.jsonl"
echo auth >"$HOME_DIR/.codex/auth.json"
rm "$HOME_DIR/.claude/.credentials.json" # logout
agent_state_save "$HOME_DIR" "$STATE" || die "save failed"
[ -f "$STATE/.claude/settings.local.json" ] || die "save missed a new file"
[ -f "$STATE/.codex/auth.json" ] || die "save missed codex auth"
[ ! -e "$STATE/.claude/.credentials.json" ] || die "logout did not propagate"
[ -f "$STATE/.claude/projects/q/s.jsonl" ] || die "claude session transcript not saved"
[ -f "$STATE/.codex/sessions/rollout.jsonl" ] || die "codex session not saved"
[ ! -e "$STATE/.claude/statsig" ] || die "claude cache reached the PVC"
[ ! -e "$STATE/.claude/shell-snapshots" ] || die "excluded dir on the PVC was kept"
[ ! -e "$STATE/.codex/log" ] || die "codex log reached the PVC"
[ ! -e "$STATE/opencode/share/log" ] || die "stale opencode log copy was kept"
[ ! -e "$AGENT_STATE_LOCK" ] || die "lock left behind"

# A separate saver must not enter a copy while a previous save holds the lock.
mkdir "$AGENT_STATE_LOCK"
echo queued >"$HOME_DIR/.claude/queued"
agent_state_save "$HOME_DIR" "$STATE" &
queued=$!
sleep 0.5
[ ! -e "$STATE/.claude/queued" ] || die "save copied while the lock was held"
rmdir "$AGENT_STATE_LOCK"
wait "$queued" || die "queued save did not recover"
[ -f "$STATE/.claude/queued" ] || die "queued save did not copy after release"
[ ! -e "$AGENT_STATE_LOCK" ] || die "queued save left its lock"

# --- SQLite under a live writer ----------------------------------------------
OC="$HOME_DIR/.local/share/opencode"
mkdir -p "$OC"
# Rows committed into the WAL and never checkpointed; the writer stays open.
python3 - "$OC/opencode.db" "$FIX/ready" <<'__PY__' &
import sqlite3, sys, time
db = sqlite3.connect(sys.argv[1])
db.execute("PRAGMA journal_mode=WAL")
db.execute("PRAGMA wal_autocheckpoint=0")
db.execute("CREATE TABLE t (v TEXT)")
db.executemany("INSERT INTO t VALUES (?)", [("x" * 100,)] * 5000)
db.commit()
open(sys.argv[2], "w").close()
time.sleep(60)
__PY__
WRITER=$!
i=0
until [ -e "$FIX/ready" ]; do
  i=$((i + 1))
  [ "$i" -lt 100 ] || die "sqlite writer never started"
  sleep 0.1
done
[ -s "$OC/opencode.db-wal" ] || die "fixture: rows should still be in the WAL"
# A torn copy from an older sync must not survive beside the new one.
mkdir -p "$STATE/opencode/share"
echo garbage >"$STATE/opencode/share/opencode.db-wal"
agent_state_save "$HOME_DIR" "$STATE" || die "save with a live database failed"
saved="$STATE/opencode/share/opencode.db"
[ -f "$saved" ] || die "database not saved"
[ ! -e "$saved-wal" ] && [ ! -e "$saved-shm" ] || die "stale -wal/-shm beside the saved database"
python3 - "$saved" <<'__PY__' || die "saved database is damaged or incomplete"
import sqlite3, sys
db = sqlite3.connect(sys.argv[1])
assert db.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
assert db.execute("SELECT count(*) FROM t").fetchone()[0] == 5000
__PY__
# A writer can commit to the WAL without changing the database file itself.
python3 - "$OC/opencode.db" <<'__PY__'
import sqlite3, sys
with sqlite3.connect(sys.argv[1]) as db:
    db.execute("INSERT INTO t VALUES ('new WAL commit')")
__PY__
[ -s "$OC/opencode.db-wal" ] || die "fixture: expected live WAL"
agent_state_save "$HOME_DIR" "$STATE" || die "save after WAL commit failed"
python3 - "$saved" <<'__PY__' || die "WAL commit was skipped"
import sqlite3, sys
with sqlite3.connect(sys.argv[1]) as db:
    assert db.execute("SELECT count(*) FROM t").fetchone()[0] == 5001
__PY__
# An unchanged live WAL database must not be rewritten on every periodic tick.
wal_inode=$(python3 -c 'import os,sys; print(os.stat(sys.argv[1]).st_ino)' "$saved")
agent_state_save "$HOME_DIR" "$STATE" || die "unchanged live-WAL save failed"
[ "$(python3 -c 'import os,sys; print(os.stat(sys.argv[1]).st_ino)' "$saved")" = "$wal_inode" ] \
  || die "unchanged live-WAL database was rewritten"

# --- restore the database, then delete it ---------------------------------
kill "$WRITER"
wait "$WRITER" 2>/dev/null || true
WRITER=''
rm -f "$OC"/opencode.db*
agent_state_restore "$HOME_DIR" "$STATE" || die "restore with a database failed"
python3 - "$OC/opencode.db" <<'__PY__' || die "restored database is damaged or incomplete"
import sqlite3, sys
db = sqlite3.connect(sys.argv[1])
assert db.execute("SELECT count(*) FROM t").fetchone()[0] == 5001
__PY__
rm -f "$OC"/opencode.db*
agent_state_save "$HOME_DIR" "$STATE" || die "save after deleting the database failed"
[ ! -e "$saved" ] || die "deleted database stayed on the PVC"

# --- Unchanged databases are not rewritten; changed/deleted backups recover --
inode() {
  python3 -c 'import os,sys; print(os.stat(sys.argv[1]).st_ino)' "$1"
}
python3 - "$OC/opencode.db" <<'__PY__'
import sqlite3, sys
with sqlite3.connect(sys.argv[1]) as db:
    db.execute("CREATE TABLE marker (v TEXT)")
    db.execute("INSERT INTO marker VALUES ('original')")
__PY__
agent_state_save "$HOME_DIR" "$STATE" || die "initial idle database save failed"
first_inode=$(inode "$saved")
agent_state_save "$HOME_DIR" "$STATE" || die "unchanged idle database save failed"
[ "$(inode "$saved")" = "$first_inode" ] || die "unchanged idle database was rewritten"

# Unchanged snapshots are NOT rewritten at 31 minutes (the old 30m cap), but
# are refreshed once they age past the 24-hour ceiling even when metadata is
# stable.
python3 - "$AGENT_STATE_SQLITE_CACHE" <<'__PY__'
import json, pathlib, sys, time
for path in pathlib.Path(sys.argv[1]).glob('*.json'):
    record = json.loads(path.read_text())
    record['recorded_ns'] = time.time_ns() - 31 * 60 * 1_000_000_000
    path.write_text(json.dumps(record))
__PY__
agent_state_save "$HOME_DIR" "$STATE" || die "31m idle save failed"
[ "$(inode "$saved")" = "$first_inode" ] || die "unchanged snapshot was rewritten at 31 minutes"

python3 - "$AGENT_STATE_SQLITE_CACHE" <<'__PY__'
import json, pathlib, sys, time
for path in pathlib.Path(sys.argv[1]).glob('*.json'):
    record = json.loads(path.read_text())
    record['recorded_ns'] = time.time_ns() - (24 * 60 * 60 + 60) * 1_000_000_000
    path.write_text(json.dumps(record))
__PY__
agent_state_save "$HOME_DIR" "$STATE" || die "periodic refresh failed"
[ "$(inode "$saved")" != "$first_inode" ] || die "expired snapshot was not refreshed"
before_invalid=$(inode "$saved")
python3 - "$AGENT_STATE_SQLITE_CACHE" <<'__PY__'
import pathlib, sys
for path in pathlib.Path(sys.argv[1]).glob('*.json'):
    path.write_text('{invalid')
__PY__
agent_state_save "$HOME_DIR" "$STATE" || die "invalid cache broke save"
[ "$(inode "$saved")" != "$before_invalid" ] || die "invalid cache did not force a backup"

# A same-size source edit with its original mtime still requires a new backup.
python3 - "$OC/opencode.db" <<'__PY__'
import os, sqlite3, sys
p = sys.argv[1]
before = os.stat(p)
with sqlite3.connect(p) as db:
    db.execute("UPDATE marker SET v='changed!'")
os.utime(p, ns=(before.st_atime_ns, before.st_mtime_ns))
__PY__
agent_state_save "$HOME_DIR" "$STATE" || die "changed database save failed"
python3 - "$saved" <<'__PY__' || die "changed source was skipped"
import sqlite3, sys
with sqlite3.connect(sys.argv[1]) as db:
    assert db.execute("SELECT v FROM marker").fetchone()[0] == "changed!"
__PY__

# A damaged or removed destination cannot be accepted from stale cache.
printf 'corrupt backup' >"$saved"
agent_state_save "$HOME_DIR" "$STATE" || die "corrupted destination recovery failed"
python3 - "$saved" <<'__PY__' || die "corrupted destination was not repaired"
import sqlite3, sys
with sqlite3.connect(sys.argv[1]) as db:
    assert db.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
    assert db.execute("SELECT v FROM marker").fetchone()[0] == "changed!"
__PY__
rm "$saved"
agent_state_save "$HOME_DIR" "$STATE" || die "missing destination recovery failed"
[ -f "$saved" ] || die "missing destination was not restored"

# A rollback-mode writer holds an exclusive lock across several backup retries.
python3 - "$OC/opencode.db" "$FIX/locked" <<'__PY__' &
import pathlib, sqlite3, sys, time
with sqlite3.connect(sys.argv[1]) as db:
    db.execute("BEGIN EXCLUSIVE")
    db.execute("UPDATE marker SET v='locked writer'")
    pathlib.Path(sys.argv[2]).touch()
    time.sleep(1)
__PY__
WRITER=$!
i=0
until [ -e "$FIX/locked" ]; do
  i=$((i + 1))
  [ "$i" -lt 100 ] || die "exclusive SQLite writer never started"
  sleep 0.02
done
agent_state_save "$HOME_DIR" "$STATE" || die "copy did not recover after SQLite unlocked"
wait "$WRITER"
WRITER=''
python3 - "$saved" <<'__PY__' || die "locked writer commit was lost"
import sqlite3, sys
with sqlite3.connect(sys.argv[1]) as db:
    assert db.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
    assert db.execute("SELECT v FROM marker").fetchone()[0] == "locked writer"
__PY__

# Any stale target journal must force cleanup, even when source is unchanged.
echo stale >"$saved-wal"
agent_state_save "$HOME_DIR" "$STATE" || die "destination sidecar recovery failed"
[ ! -e "$saved-wal" ] || die "stale destination sidecar survived skip"

# Simulate a commit after a backup snapshot but before cache metadata is made.
# The next save must copy the commit rather than trusting the stale snapshot.
cat >"$FIX/commit-after-backup.mjs" <<'__JS__'
import sqlite from "node:sqlite";
const originalBackup = sqlite.backup;
sqlite.backup = async (...args) => {
  const result = await originalBackup(...args);
  const writer = new sqlite.DatabaseSync(process.env.RACE_SOURCE);
  try {
    writer.exec("UPDATE marker SET v='during backup'");
  } finally {
    writer.close();
  }
  return result;
};
__JS__
python3 - "$OC/opencode.db" <<'__PY__'
import sqlite3, sys
with sqlite3.connect(sys.argv[1]) as db:
    db.execute("UPDATE marker SET v='before backup'")
__PY__
RACE_SOURCE="$OC/opencode.db" NODE_OPTIONS="--import=$FIX/commit-after-backup.mjs" \
  agent_state_save "$HOME_DIR" "$STATE" || die "race-injected save failed"
python3 - "$saved" <<'__PY__' || die "race fixture did not take the older snapshot"
import sqlite3, sys
with sqlite3.connect(sys.argv[1]) as db:
    assert db.execute("SELECT v FROM marker").fetchone()[0] == "before backup"
__PY__
agent_state_save "$HOME_DIR" "$STATE" || die "save after concurrent source write failed"
python3 - "$saved" <<'__PY__' || die "write during backup was missed"
import sqlite3, sys
with sqlite3.connect(sys.argv[1]) as db:
    assert db.execute("SELECT v FROM marker").fetchone()[0] == "during backup"
__PY__

# A source journal forces a real copy and an invalid cache never breaks saves.
before_journal=$(inode "$saved")
: >"$OC/opencode.db-journal"
agent_state_save "$HOME_DIR" "$STATE" || die "save with source journal failed"
[ "$(inode "$saved")" != "$before_journal" ] || die "database with a source journal was skipped"
rm -f "$OC/opencode.db-journal"
cache_dir=$AGENT_STATE_SQLITE_CACHE
AGENT_STATE_SQLITE_CACHE="$FIX/not-a-dir"
echo file >"$AGENT_STATE_SQLITE_CACHE"
agent_state_save "$HOME_DIR" "$STATE" || die "unwritable cache broke database save"
AGENT_STATE_SQLITE_CACHE=$cache_dir

# Files named like databases but containing other data retain the copy fallback.
printf 'not sqlite' >"$OC/other.db"
agent_state_save "$HOME_DIR" "$STATE" || die "non-SQLite fallback save failed"
[ "$(cat "$STATE/opencode/share/other.db")" = 'not sqlite' ] || die "non-SQLite fallback content differs"

# An unreadable source directory must fail the save without deleting PVC backups.
if [ "$(id -u)" -ne 0 ]; then
  chmod 000 "$OC"
  if agent_state_save "$HOME_DIR" "$STATE" 2>/dev/null; then
    chmod 700 "$OC"
    die "unreadable source directory unexpectedly succeeded"
  fi
  chmod 700 "$OC"
  [ -f "$saved" ] || die "unreadable source directory deleted existing PVC backup"
fi

# Exercise the entrypoint's real shutdown trap and save function against a
# disposable home; no git auth, repo sync, agent installation, or PVC needed.
export SAVER_STOP="$FIX/stop"
sed -n '/^save_state() {/,/^trap on_term TERM INT$/p' "$SCRIPT_DIR/../init-workspace.sh" \
  | sed 's|^SAVER_STOP=.*|: "${SAVER_STOP:?}"|' >"$FIX/shutdown.sh"
(
  node --input-type=module - "$HOME_DIR/.claude/shutdown" "$STATE/.claude/shutdown" "$FIX/server-ready" <<'__JS__' &
import fs from "node:fs";
const [home, state, ready] = process.argv.slice(2);
process.on("SIGTERM", () => {
  const previous = fs.readFileSync(state, "utf8");
  fs.writeFileSync(home, previous + " after TERM");
  process.exit(0);
});
fs.writeFileSync(home, "before TERM");
fs.writeFileSync(ready, String(process.pid));
setInterval(() => {}, 1000);
__JS__
  T3_PID=$!
  export DOCKER_PROXY_PID=''
  export STATE_SAVES=1
  export STATE_DIR="$STATE"
  export AGENT_STATE_SAVE_INTERVAL=120
  # shellcheck disable=SC1091 # generated from init-workspace.sh above
  . "$FIX/shutdown.sh"
  touch "$FIX/trap-ready"
  wait "$T3_PID"
) &
entrypoint=$!
i=0
until [ -e "$FIX/trap-ready" ] && [ -e "$FIX/server-ready" ]; do
  i=$((i + 1))
  [ "$i" -lt 100 ] || die "shutdown fixture did not start"
  sleep 0.02
done
kill -TERM "$entrypoint"
shutdown_rc=0
wait "$entrypoint" || shutdown_rc=$?
[ "$shutdown_rc" = 143 ] || die "shutdown did not return the signal exit status"
[ "$(cat "$STATE/.claude/shutdown")" = "before TERM after TERM" ] || die "shutdown saves were out of order"
[ ! -e "$AGENT_STATE_LOCK" ] || die "shutdown left its lock"
rm "$FIX/server-ready"

echo "PASS: agent-state restore/save"
