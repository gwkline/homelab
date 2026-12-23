#!/bin/sh
set -eu

WORKER_DIR="$(cd "$(dirname "$0")/.." && pwd)"
PREPARE="${WORKER_DIR}/prepare"
export SKILLS_SYNC_BIN="${SKILLS_SYNC_BIN:-${WORKER_DIR}/../../../tools/skills/dist/main.mjs}"
FIX="$(mktemp -d)"
trap 'rm -rf "$FIX"' EXIT

export FACTORY_REPO=example/fixture
export CLONE_URL="file://${FIX}/origin"
export WORK_DIR="${FIX}/workspace with spaces"
export SKILLS_REF=""
export HOME="${FIX}/home"
mkdir -p "$HOME"

expect_exit() {
  expected="$1"
  shift
  actual=0
  "$@" > "${FIX}/prepare.log" 2>&1 || actual=$?
  if [ "$expected" != "$actual" ]; then
    echo "FAIL: expected prepare exit $expected, got $actual"
    cat "${FIX}/prepare.log"
    exit 1
  fi
}

git init -qb main "${FIX}/origin"
git -C "${FIX}/origin" config user.email fixture@localhost
git -C "${FIX}/origin" config user.name fixture
mkdir -p "${FIX}/origin/skills/category/example"
printf '# Example\n' > "${FIX}/origin/skills/category/example/SKILL.md"
git -C "${FIX}/origin" add skills
git -C "${FIX}/origin" commit -qm main
git -C "${FIX}/origin" switch -qc repair
git -C "${FIX}/origin" commit -qm repair --allow-empty
repair_sha="$(git -C "${FIX}/origin" rev-parse HEAD)"
git -C "${FIX}/origin" switch -q main

expect_exit 0 "$PREPARE"
[ "$(git -C "${WORK_DIR}/repo" config remote.origin.url)" = "https://github.com/example/fixture.git" ]
[ "$(git -C "${WORK_DIR}/repo" branch --show-current)" = main ]

expect_exit 0 env CLONE_URL="file://${FIX}/missing" sh "$PREPARE"
expect_exit 0 env GIT_CONFIG_COUNT=1 \
  "GIT_CONFIG_KEY_0=url.${CLONE_URL}.insteadOf" \
  GIT_CONFIG_VALUE_0=https://github.com/example/fixture.git FACTORY_CLONE_REF=repair "$PREPARE"
[ "$(git -C "${WORK_DIR}/repo" rev-parse HEAD)" = "$repair_sha" ]
expect_exit 78 env GIT_CONFIG_COUNT=1 \
  "GIT_CONFIG_KEY_0=url.${CLONE_URL}.insteadOf" \
  GIT_CONFIG_VALUE_0=https://github.com/example/fixture.git FACTORY_CLONE_REF=missing "$PREPARE"
echo "PASS: direct and sh invocations clone, reuse the checkout, and honor the repair ref"

ln -s "$WORK_DIR" "${FIX}/linked-work"
expect_exit 78 env WORK_DIR="${FIX}/linked-work" "$PREPARE"
mkdir -p "${FIX}/linked-repo" "${FIX}/linked-git/repo"
ln -s "${WORK_DIR}/repo" "${FIX}/linked-repo/repo"
ln -s "${WORK_DIR}/repo/.git" "${FIX}/linked-git/repo/.git"
expect_exit 78 env WORK_DIR="${FIX}/linked-repo" "$PREPARE"
expect_exit 78 env WORK_DIR="${FIX}/linked-git" "$PREPARE"
[ "$(git -C "${WORK_DIR}/repo" rev-parse HEAD)" = "$repair_sha" ]
echo "PASS: prepare refuses symlinks at the workspace, repo, and .git boundaries"

export SKILLS_TARGET="${WORK_DIR}/skills-generated"
export SKILLS_STATUS_FILE="${FIX}/skills-status.json"
export SKILLS_REPO_URL="$CLONE_URL"
export SKILLS_WORKDIR="${FIX}/skills-checkout"
[ ! -e "$SKILLS_TARGET" ]
expect_exit 0 env SKILLS_REF=main SKILLS_ALLOWLIST=category/example "$PREPARE"
[ -f "${SKILLS_TARGET}/category/example/SKILL.md" ]
expect_exit 78 env SKILLS_REF=main SKILLS_ALLOWLIST=category/missing "$PREPARE"
grep -q 'private skills sync failed (allowlisted skill missing' "${FIX}/prepare.log"
[ -f "${SKILLS_TARGET}/category/example/SKILL.md" ]
echo "PASS: optional sourced skills sync installs an allowlisted skill and fails closed when configured sync fails"

expect_exit 78 env FACTORY_REPO=invalid "$PREPARE"
expect_exit 1 env WORK_DIR="${FIX}/failed-clone" CLONE_URL="file://${FIX}/missing" "$PREPARE"
echo "PASS: invalid input exits 78 and clone failure exits 1"
