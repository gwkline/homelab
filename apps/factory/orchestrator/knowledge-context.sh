#!/bin/sh
set -eu

: "${1:?usage: knowledge-context.sh <owner/name> <issue.json> <out.json>}"
: "${2:?missing issue.json path}"
: "${3:?missing output record path}"
exec node "$(dirname "$0")/knowledge-context.ts" "$@"
