#!/bin/sh
# Sourced by init-workspace.

agent_state_restore() {
  node --disable-warning=ExperimentalWarning "${AGENT_STATE_ENTRYPOINT:-/usr/local/lib/agent-state.mjs}" restore "$1" "$2"
}

agent_state_save() {
  AGENT_STATE_LOCK="${AGENT_STATE_LOCK:-}" AGENT_STATE_SQLITE_CACHE="${AGENT_STATE_SQLITE_CACHE:-}" \
    AGENT_STATE_SQLITE_MAX_IDLE_SECS="${AGENT_STATE_SQLITE_MAX_IDLE_SECS:-}" \
    node --disable-warning=ExperimentalWarning "${AGENT_STATE_ENTRYPOINT:-/usr/local/lib/agent-state.mjs}" save "$1" "$2"
}
