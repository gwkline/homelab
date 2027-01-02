#!/bin/sh
# One-time, idempotent copy of the current Mac markdown corpus onto the NAS.
# Existing NAS files are left in place when the Mac copy is unchanged.
set -eu

src=${PERSONAL_KNOWLEDGE_ROOT:-}
dest_root=${PERSONAL_KNOWLEDGE_NAS:-}
if [ -z "$src" ] || [ -z "$dest_root" ]; then
  echo "PERSONAL_KNOWLEDGE_ROOT and PERSONAL_KNOWLEDGE_NAS are required" >&2
  exit 1
fi
if [ ! -d "$src" ]; then
  echo "corpus directory is missing: $src" >&2
  exit 1
fi

mkdir -p "$dest_root/corpus" "$dest_root/raw/imessage"
# Do not copy publisher state, git metadata, or tooling into the NAS corpus.
# Leave NAS files the Mac tree does not have, including later cluster extracts.
rsync -a \
  --exclude '.cache/' \
  --exclude '.git/' \
  --exclude 'tools/' \
  --exclude '.DS_Store' \
  "$src"/ "$dest_root/corpus"/
echo "seeded corpus into $dest_root/corpus"
