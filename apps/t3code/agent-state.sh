#!/bin/sh
# Agent CLI state (logins, config, the OpenCode database) on the data PVC.
# The CLIs keep it under $HOME in the container; agent_state_restore copies
# the PVC copy in at start, agent_state_save mirrors it back. Saves propagate
# deletions (a logout stays logged out), copy each file atomically, and copy
# SQLite databases through SQLite's backup API, never as raw files, so a save
# taken mid-write is never torn.
#
# Sourced by init-workspace; needs rsync and python3.

# One line per directory: <path under $HOME> <path under the state dir>
# [names excluded at its top level]. Logs, caches and repo clones stay
# container-local. Claude's projects/ and Codex's sessions/ are kept: they are
# the transcripts T3 Code threads resume from, and every deploy restarts the
# pod.
AGENT_STATE_DIRS='
.claude .claude shell-snapshots statsig todos logs debug cache
.codex .codex log cache
.config/opencode .config/opencode node_modules
.local/share/opencode opencode/share log repos snapshot bin
.config/cursor .config/cursor
.cursor cursor projects
'

# SQLite files are handled by _agent_state_sqlite, never by rsync.
_AGENT_STATE_SQLITE='*.db *.db-wal *.db-shm *.db-journal *.sqlite *.sqlite-wal *.sqlite-shm *.sqlite-journal'

# _agent_state_rsync <from> <to> <delete: 1|0> [excluded...]
_agent_state_rsync() {
  _from=$1 _to=$2 _delete=$3
  shift 3
  [ -d "$_from" ] || return 0
  mkdir -p "$_to"
  set -f
  _args=''
  for _x in "$@"; do _args="$_args --exclude=/$_x"; done
  for _x in $_AGENT_STATE_SQLITE; do _args="$_args --exclude=$_x"; done
  if [ "$_delete" = 1 ]; then _args="$_args --delete"; fi
  # shellcheck disable=SC2086 # _args is a word list built above
  rsync -a $_args "$_from/" "$_to/" || {
    set +f
    return 1
  }
  set +f
  if [ "$_delete" = 1 ]; then
    # Excluded names are protected from --delete; drop copies older syncs left.
    for _x in "$@"; do
      [ ! -e "${_to:?}/$_x" ] || rm -rf "${_to:?}/$_x"
    done
  fi
}

# _agent_state_sqlite_all <home> <state-dir> <delete: 1|0> <dirs-list>: in a
# single Python process, copy every SQLite database across <dirs-list> with the
# backup API (written to a temporary name, fsynced once, then renamed), drop
# stale -wal/-shm/-journal files next to the copy, and with delete=1 remove
# databases that no longer exist in the source. A database whose main file and
# WAL (if present) are unchanged since the last backup skips repeated saves; it
# is eligible for a full refresh after 24 hours (configurable via
# AGENT_STATE_SQLITE_MAX_IDLE_SECS). Restore always takes a copy.
_agent_state_sqlite_all() {
  AGENT_STATE_DIRS="$4" python3 - "$1" "$2" "$3" <<'__PY__'
import hashlib, json, os, shutil, sqlite3, stat, sys, tempfile, time

home_root, state_root, delete = sys.argv[1], sys.argv[2], sys.argv[3] == "1"
SUFFIXES = (".db", ".sqlite")
SIDECARS = ("-wal", "-shm", "-journal")
CACHE = os.environ.get("AGENT_STATE_SQLITE_CACHE", "/tmp/t3-agent-state-sqlite-cache")
DEFAULT_MAX_IDLE_SECS = 24 * 60 * 60

def parse_max_idle_ns():
    raw = os.environ.get("AGENT_STATE_SQLITE_MAX_IDLE_SECS", str(DEFAULT_MAX_IDLE_SECS))
    try:
        secs = int(raw)
    except ValueError:
        secs = DEFAULT_MAX_IDLE_SECS
    return max(0, secs) * 1_000_000_000

MAX_IDLE_NS = parse_max_idle_ns()

# Cache is an optimization, never an authority: a lost, invalid or unwritable
# cache must cause another backup. No cache is used for restore. Fingerprint
# both ends (and any active WAL) so a replaced, edited, WAL-committed or
# missing backup can never be skipped.
def file_token(path):
    try:
        st = os.stat(path)
        if not stat.S_ISREG(st.st_mode):
            return None
        return [st.st_dev, st.st_ino, st.st_size, st.st_mtime_ns, st.st_ctime_ns]
    except OSError:
        return None

def wal_token(path):
    wal = path + "-wal"
    try:
        st = os.stat(wal)
    except FileNotFoundError:
        return None
    except OSError:
        return False
    if not stat.S_ISREG(st.st_mode):
        return False
    if st.st_size == 0:
        return None
    if st.st_size > 16 * 1024 * 1024:
        return False
    h = hashlib.sha256()
    try:
        # Hash the active WAL so reused frames within the same mtime tick
        # (e.g. after a PASSIVE/RESTART checkpoint) cannot alias a cached token.
        with open(wal, "rb") as f:
            for chunk in iter(lambda: f.read(65536), b""):
                h.update(chunk)
    except OSError:
        return False
    return [st.st_dev, st.st_ino, st.st_size, st.st_mtime_ns, st.st_ctime_ns, h.hexdigest()]

def source_token(path):
    token = file_token(path)
    if token is None:
        return None
    try:
        # A rollback journal, even an empty one, indicates an in-flight writer.
        if os.path.lexists(path + "-journal"):
            return None
    except OSError:
        return None
    wal = wal_token(path)
    if wal is False:
        return None
    return [token, wal]

def cache_path(s, d):
    key = hashlib.sha256(os.fsencode(s) + b"\0" + os.fsencode(d)).hexdigest()
    return os.path.join(CACHE, key + ".json")

def can_skip(s, d, tok):
    if not delete or tok is None or any(os.path.lexists(d + side) for side in SIDECARS):
        return False
    dest_token = file_token(d)
    if dest_token is None:
        return False
    try:
        with open(cache_path(s, d), encoding="utf-8") as f:
            cached = json.load(f)
        age = time.time_ns() - cached["recorded_ns"]
        return (cached["source"] == tok and cached["dest"] == dest_token
                and 0 <= age < MAX_IDLE_NS)
    except (OSError, ValueError, TypeError, KeyError):
        return False

def remember(s, d, before):
    # A write during the backup can mean its snapshot predates the current
    # source. Record only a source (db + WAL) that stayed unchanged across
    # the copy, so the next pass otherwise performs a full backup again.
    after = source_token(s)
    dest_token = file_token(d)
    if not delete or before is None or before != after or dest_token is None:
        return
    tmpname = None
    try:
        os.makedirs(CACHE, mode=0o700, exist_ok=True)
        with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=CACHE, delete=False) as f:
            tmpname = f.name
            json.dump({"source": after, "dest": dest_token, "recorded_ns": time.time_ns()}, f)
        os.replace(tmpname, cache_path(s, d))
        tmpname = None
    except OSError:
        pass
    finally:
        if tmpname is not None:
            try:
                os.remove(tmpname)
            except OSError:
                pass

def remove(path):
    for p in [path] + [path + s for s in SIDECARS]:
        if os.path.exists(p):
            os.remove(p)

def backup(s, tmp):
    a = sqlite3.connect(s, timeout=10)
    try:
        b = sqlite3.connect(tmp)
        try:
            # tmp is disposable and atomically replaced over d after a single
            # fsync; skip rollback-journal and per-step sync overhead on tmp.
            b.execute("PRAGMA journal_mode=OFF")
            b.execute("PRAGMA synchronous=OFF")
            a.backup(b)
        finally:
            b.close()
    finally:
        a.close()
    fd = os.open(tmp, os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)

def databases(root, excluded):
    found = set()
    walk_err = False
    if not os.path.isdir(root):
        return found, walk_err
    def on_error(err):
        nonlocal walk_err
        walk_err = True
        print("[agent-state] cannot scan %s: %s" % (root, err), file=sys.stderr)
    for here, dirs, files in os.walk(root, onerror=on_error):
        if here == root:
            dirs[:] = [d for d in dirs if d not in excluded]
        for name in files:
            if name.endswith(SUFFIXES) and not (here == root and name in excluded):
                found.add(os.path.relpath(os.path.join(here, name), root))
    return found, walk_err

failed = False
for line in os.environ.get("AGENT_STATE_DIRS", "").splitlines():
    parts = line.split()
    if len(parts) < 2:
        continue
    home_rel, state_rel, excluded = parts[0], parts[1], set(parts[2:])
    if delete:
        src, dst = os.path.join(home_root, home_rel), os.path.join(state_root, state_rel)
    else:
        src, dst = os.path.join(state_root, state_rel), os.path.join(home_root, home_rel)
    if not os.path.isdir(src):
        continue
    wanted, src_err = databases(src, excluded)
    if src_err:
        failed = True
    for rel in sorted(wanted):
        s, d = os.path.join(src, rel), os.path.join(dst, rel)
        os.makedirs(os.path.dirname(d), exist_ok=True)
        before = source_token(s) if delete else None
        if can_skip(s, d, before):
            continue
        tmp = "%s.tmp-%d" % (d, os.getpid())
        try:
            try:
                backup(s, tmp)
            except sqlite3.DatabaseError as e:
                if "not a database" not in str(e):
                    raise
                # Named like a database but isn't one: an atomic plain copy.
                remove(tmp)
                shutil.copy2(s, tmp)
            for side in SIDECARS:
                if os.path.exists(d + side):
                    os.remove(d + side)
            os.replace(tmp, d)
            remember(s, d, before)
        except (OSError, sqlite3.Error) as e:
            failed = True
            print("[agent-state] cannot copy %s: %s" % (s, e), file=sys.stderr)
        remove(tmp)
    if delete and not src_err:
        existing, _ = databases(dst, excluded)
        for rel in existing - wanted:
            remove(os.path.join(dst, rel))
sys.exit(1 if failed else 0)
__PY__
}

# agent_state_restore <home> <state-dir>: PVC copy into the container. Files
# the image ships but the PVC lacks are left alone.
agent_state_restore() {
  _rc=0
  _ok_dirs=''
  while read -r _home_rel _state_rel _excl; do
    [ -n "$_home_rel" ] || continue
    # shellcheck disable=SC2086 # _excl is a word list
    if _agent_state_rsync "$2/$_state_rel" "$1/$_home_rel" 0 $_excl; then
      _ok_dirs="${_ok_dirs}${_home_rel} ${_state_rel} ${_excl}
"
    else
      _rc=1
    fi
  done <<EOF
$AGENT_STATE_DIRS
EOF
  [ -z "$_ok_dirs" ] || _agent_state_sqlite_all "$1" "$2" 0 "$_ok_dirs" || _rc=1
  return "$_rc"
}

# agent_state_save <home> <state-dir>: mirror the container's state onto the
# PVC. Serialized with a lock, because the periodic save and the shutdown
# save can overlap.
agent_state_save() {
  _lock="${AGENT_STATE_LOCK:-/tmp/agent-state.lock}"
  _tries=0
  until mkdir "$_lock" 2>/dev/null; do
    _tries=$((_tries + 1))
    [ "$_tries" -lt 100 ] || return 1
    sleep 0.1
  done
  _rc=0
  _ok_dirs=''
  while read -r _home_rel _state_rel _excl; do
    [ -n "$_home_rel" ] || continue
    # shellcheck disable=SC2086 # _excl is a word list
    if _agent_state_rsync "$1/$_home_rel" "$2/$_state_rel" 1 $_excl; then
      _ok_dirs="${_ok_dirs}${_home_rel} ${_state_rel} ${_excl}
"
    else
      _rc=1
    fi
  done <<EOF
$AGENT_STATE_DIRS
EOF
  [ -z "$_ok_dirs" ] || _agent_state_sqlite_all "$1" "$2" 1 "$_ok_dirs" || _rc=1
  rmdir "$_lock"
  return "$_rc"
}
