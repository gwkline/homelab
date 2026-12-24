import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { assert } from "vitest";

import { now } from "./factory-reclaimer-fixtures.ts";

const { join } = path;
const root = fileURLToPath(new URL("../../../", import.meta.url));
const writeExecutable = (filePath: string, contents: string) => {
  writeFileSync(filePath, contents, "utf-8");
  chmodSync(filePath, 0o755);
};

interface ReclaimerFixture {
  authFailures?: number;
  comments?: Readonly<Record<number, readonly string[]>>;
  cooldownHours?: number;
  dryRun?: string;
  failComments?: string;
  failEdit?: boolean;
  failListing?: boolean;
  failPr?: string;
  issues: readonly {
    labels: readonly { name: string }[];
    number: number;
    title: string;
  }[];
  labelContents?: string;
  maxAttempts?: number;
  openPr?: string;
}

export const runReclaimer = ({
  comments = {},
  dryRun = "false",
  authFailures = 0,
  failComments = "",
  failEdit = false,
  failListing = false,
  failPr = "",
  issues,
  labelContents,
  maxAttempts = 4,
  openPr = "",
  cooldownHours = 24,
}: ReclaimerFixture) => {
  const fixture = mkdtempSync(join(tmpdir(), "factory-reclaimer-"));
  const gh = join(fixture, "fixture-gh");
  writeExecutable(
    gh,
    `#!/bin/sh
set -eu
printf '%s\\n' "$*" >> "$GH_FIXTURE_DIR/trace.log"
case "$*" in
  *"auth status"*)
    count=$(cat "$GH_FIXTURE_DIR/auth-count")
    printf '%s\n' "$((count + 1))" > "$GH_FIXTURE_DIR/auth-count"
    [ "$count" -ge ${authFailures} ] || exit 1
    ;;
  *"issues?"*) ${failListing ? "exit 1" : `cat "$GH_FIXTURE_DIR/issues.json"`} ;;
  *"/comments?per_page=100"*)
    number=$(printf '%s' "$*" | sed -n 's#.*issues/\\([0-9][0-9]*\\)/comments.*#\\1#p')
    [ "$number" != "$FAIL_COMMENTS" ] || exit 1
    cat "$GH_FIXTURE_DIR/comments-$number.json"
    ;;
  *"pr list"*)
    case "$*" in
      *"factory/issue-$FAIL_PR/code-pr"*) exit 1 ;;
      *"factory/issue-$OPEN_PR/code-pr"*) printf '1\\n' ;;
      *) printf '0\\n' ;;
    esac
    ;;
  *"issue edit"*)
    ${failEdit ? "exit 13" : ":"}
    number=$(printf '%s' "$*" | sed -n 's/.*issue edit \\([0-9][0-9]*\\).*/\\1/p')
    case "$*" in
      *"--add-label factory/queued"*) printf 'requeue:%s\\n' "$number" >> "$GH_FIXTURE_DIR/actions.log" ;;
      *"--add-label factory/stuck"*) printf 'stuck:%s\\n' "$number" >> "$GH_FIXTURE_DIR/actions.log" ;;
    esac
    printf '%s\\n' "$*" >> "$GH_FIXTURE_DIR/writes.log"
    ;;
  *"issue comment"*|*"repos/"*"/labels"*) printf '%s\\n' "$*" >> "$GH_FIXTURE_DIR/writes.log" ;;
  *) printf '{}\\n' ;;
esac
`
  );
  const preload = join(fixture, "clock.mjs");
  writeFileSync(preload, `Date.now = () => ${now * 1000};\n`, "utf-8");

  writeFileSync(
    join(fixture, "issues.json"),
    JSON.stringify([issues]),
    "utf-8"
  );
  for (const [number, bodies] of Object.entries(comments)) {
    writeFileSync(
      join(fixture, `comments-${number}.json`),
      JSON.stringify(bodies.map((body) => ({ body }))),
      "utf-8"
    );
  }
  // slop: remove the subprocess fixture even when setup or execution fails
  try {
    for (const log of ["actions", "trace", "writes"]) {
      writeFileSync(join(fixture, `${log}.log`), "", "utf-8");
    }
    writeFileSync(join(fixture, "auth-count"), "0\n", "utf-8");
    if (labelContents !== undefined) {
      writeFileSync(join(fixture, "labels.json"), labelContents, "utf-8");
    }
    const { error, status, stderr, stdout } = spawnSync(
      "sh",
      [join(root, "apps/factory/orchestrator/run-reclaimer.sh")],
      {
        encoding: "utf-8",
        env: {
          // slop: retain PATH for the Node and shell subprocesses
          ...process.env,
          GH_AUTH_SKIP: authFailures > 0 ? "" : "1",
          GH_FIXTURE_DIR: fixture,
          GH_BIN: gh,
          NODE_OPTIONS: `--import=${preload}`,
          TZ: "UTC",
          FACTORY_LIB_DIR: fixture,
          FACTORY_REPOS: "owner/repo",
          FACTORY_RECLAIM_DRY_RUN: dryRun,
          FACTORY_RETRY_ATTEMPTS: "3",
          FACTORY_RETRY_DELAY: "0",
          RECLAIMER_MAX_ATTEMPTS: String(maxAttempts),
          RECLAIMER_COOLDOWN_H: String(cooldownHours),
          FAIL_COMMENTS: failComments,
          FAIL_PR: failPr,
          OPEN_PR: openPr,
        },
      }
    );
    assert.ifError(error);
    const log = (name: string) =>
      readFileSync(join(fixture, `${name}.log`), "utf-8");
    return {
      actions: log("actions").trim().split("\n").filter(Boolean),
      status,
      stderr,
      output: stdout,
      trace: log("trace").trim().split("\n").filter(Boolean),
      writes: log("writes"),
    };
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
};
