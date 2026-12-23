#!/bin/sh

skills_cli() (
  _skills_node=${SKILLS_SYNC_NODE:-/usr/local/lib/skills-sync/node}
  if [ -z "${SKILLS_SYNC_NODE:-}" ] && [ ! -x "$_skills_node" ]; then
    _skills_node=node
  fi
  "$_skills_node" "${SKILLS_SYNC_BIN:-/usr/local/lib/skills-sync/main.mjs}" "$@"
)

skills_sync() {
  SKILLS_LINK_DIRS='' skills_cli sync
}

skills_link_generated() {
  skills_cli attach "$@"
}

skills_main() {
  skills_cli sync
}

case "$0" in
  *skills-lib.sh)
    skills_main "$@"
    exit $?
    ;;
esac
