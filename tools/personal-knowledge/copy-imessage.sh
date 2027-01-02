#!/bin/sh
# Copy a consistent snapshot of the Mac Messages database onto the NAS.
# The cluster extracts markdown from that snapshot. This script does not
# publish to Knowledge and does not need an agent.
set -eu

src=${IMESSAGE_DB:-"$HOME/Library/Messages/chat.db"}
dest_root=${PERSONAL_KNOWLEDGE_NAS:-}
if [ -z "$dest_root" ]; then
  echo "PERSONAL_KNOWLEDGE_NAS must name the NAS directory mounted on this Mac" >&2
  exit 1
fi
if [ ! -f "$src" ]; then
  echo "iMessage database is missing: $src" >&2
  exit 1
fi

dest_dir=$dest_root/raw/imessage
mkdir -p "$dest_dir"
tmp=$dest_dir/chat.db.tmp
rm -f "$tmp"
# .backup takes a consistent snapshot while Messages may still be writing.
sqlite3 "$src" ".backup '$tmp'"
mv "$tmp" "$dest_dir/chat.db"
rm -f "$dest_dir/chat.db-wal" "$dest_dir/chat.db-shm"
echo "copied iMessage snapshot to $dest_dir/chat.db"
