#!/bin/sh
set -eu
: "${BOARD_URL:?No agent board configured}"
node_bin=/usr/local/bin/node
if [ -x /usr/local/lib/skills-sync/node ]; then
  node_bin=/usr/local/lib/skills-sync/node
fi
exec "$node_bin" /opt/board/node_modules/@vercel/board/dist/cli.mjs "$@"
