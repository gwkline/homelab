import { execFileSync } from "node:child_process";
import {
  chmodSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { it } from "@effect/vitest";
import { assert } from "vitest";

import { planFactoryReclaimerTick } from "../src/factory-reclaimer.ts";

const { join } = path;
const root = fileURLToPath(new URL("../../../", import.meta.url));
const now = Date.parse("2026-09-05T00:00:00Z") / 1000;
const ago = (hours, minutes = 0) =>
  new Date(now * 1000 - (hours * 60 + minutes) * 60_000).toISOString();
const candidate = (
  number,
  labels = ["factory/failed"],
  title = `issue ${number}`
) => ({
  isPullRequest: false,
  labels,
  number,
  title,
});
const success = (value) => ({ _tag: "success", value });
const observed = (value, { openPullRequest = false, comments = [] } = {}) => ({
  candidate: value,
  comments: success(comments),
  openPullRequest: success(openPullRequest),
});
const marker = (number, timestamp) =>
  `<!-- factory:run:${number}:${timestamp} -->`;
const plan = (
  repositories,
  { maxAttempts = 4, cooldownHours = 24, nowEpochSeconds = now } = {}
) =>
  planFactoryReclaimerTick({
    cooldownHours,
    maxAttempts,
    nowEpochSeconds,
    repositories,
  });

it("keeps repository and oldest-first candidate ordering and acts once", () => {
  const result = plan([
    {
      repo: "owner/first",
      candidates: success([
        observed(candidate(1, ["factory/failed", "factory/queued"])),
        {
          ...observed(candidate(2)),
          openPullRequest: { _tag: "failure" },
        },
        {
          ...observed(candidate(3)),
          comments: { _tag: "failure" },
        },
        observed(candidate(4), { comments: [marker(4, ago(23, 59))] }),
        observed(candidate(5), { comments: [marker(5, ago(24))] }),
        observed(candidate(6), { comments: [marker(6, ago(100))] }),
      ]),
    },
    {
      repo: "owner/second",
      candidates: success([observed(candidate(7), { comments: [] })]),
    },
  ]);

  assert.deepEqual(result.action, {
    issue: 5,
    kind: "requeue",
    reason: "attempt 1/4, last run 24h ago",
    repo: "owner/first",
  });
  assert.deepEqual(
    result.skipped.map(({ issue, reason }) => [issue, reason]),
    [
      [1, "excluded"],
      [2, "open-pr-read-failed"],
      [3, "comments-read-failed"],
      [4, "cooling-down"],
    ]
  );
});

it("preserves open-PR, attempt-limit, missing-marker, parse-fallback and cooldown boundaries", () => {
  const openPr = plan([
    {
      repo: "owner/repo",
      candidates: success([observed(candidate(8), { openPullRequest: true })]),
    },
  ]);
  assert.equal(openPr.action?.kind, "stuck");
  assert.match(
    openPr.action?.reason ?? "",
    /open PR on factory\/issue-8\/code-pr/u
  );

  const exhausted = plan([
    {
      repo: "owner/repo",
      candidates: success([
        observed(candidate(9), {
          comments: [
            marker(9, ago(200)),
            marker(9, ago(100)),
            marker(9, ago(50)),
            marker(9, ago(25)),
          ],
        }),
      ]),
    },
  ]);
  assert.equal(exhausted.action?.kind, "stuck");
  assert.match(exhausted.action?.reason ?? "", /attempts exhausted \(4\/4\)/u);

  const noMarker = plan([
    { repo: "owner/repo", candidates: success([observed(candidate(10))]) },
  ]);
  assert.equal(noMarker.action?.kind, "stuck");
  assert.match(noMarker.action?.reason ?? "", /attempts exhausted \(0\/4\)/u);

  const parseFallback = plan(
    [
      {
        repo: "owner/repo",
        candidates: success([
          observed(candidate(11), {
            comments: [marker(11, "2026-99-99T00:00:00Z")],
          }),
        ]),
      },
    ],
    { cooldownHours: 0 }
  );
  assert.equal(parseFallback.action?.kind, "requeue");
  assert.match(parseFallback.action?.reason ?? "", /last run 0h ago/u);

  const exactAttemptLimit = plan(
    [
      {
        repo: "owner/repo",
        candidates: success([
          observed(candidate(12), { comments: [marker(12, ago(48))] }),
        ]),
      },
    ],
    { maxAttempts: 1 }
  );
  assert.equal(exactAttemptLimit.action?.kind, "stuck");
});

it("continues safely after failed reads, excludes pull requests, and fails closed on listing errors", () => {
  const result = plan([
    { repo: "owner/broken", candidates: { _tag: "failure" } },
    {
      repo: "owner/repo",
      candidates: success([
        observed({ ...candidate(13), isPullRequest: true }),
        {
          ...observed(candidate(14)),
          openPullRequest: { _tag: "failure" },
        },
        {
          ...observed(candidate(15)),
          comments: { _tag: "failure" },
        },
      ]),
    },
  ]);
  assert.equal(result.action, null);
  assert.deepEqual(
    result.skipped.map(({ issue, reason }) => [issue, reason]),
    [
      [null, "candidate-list-read-failed"],
      [13, "excluded"],
      [14, "open-pr-read-failed"],
      [15, "comments-read-failed"],
    ]
  );
});

const writeExecutable = (filePath, contents) => {
  writeFileSync(filePath, contents, "utf-8");
  chmodSync(filePath, 0o755);
};

const shellScenario = ({
  comments = {},
  failComments = "",
  failListing = false,
  failPr = "",
  issues,
  maxAttempts = 4,
  openPr = "",
  cooldownHours = 24,
}) => {
  const fixture = mkdtempSync(join(tmpdir(), "factory-reclaimer-parity-"));
  const bin = join(fixture, "bin");
  mkdirSync(bin);
  writeExecutable(
    join(bin, "gh"),
    `#!/bin/sh
set -eu
case "$*" in
  *"auth status"*) exit 0 ;;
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
  writeExecutable(
    join(bin, "date"),
    `#!/bin/sh
case "$*" in
  "-u +%s") printf '%s\\n' "$TEST_NOW" ;;
  "-u +%Y-%m-%dT%H:%M:%SZ") printf '2026-09-05T00:00:00Z\\n' ;;
  *) exec /bin/date "$@" ;;
esac
`
  );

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
  writeFileSync(join(fixture, "actions.log"), "", "utf-8");
  writeFileSync(join(fixture, "writes.log"), "", "utf-8");

  let output = "";
  try {
    output = execFileSync(
      "sh",
      [join(root, "apps/factory/orchestrator/run-reclaimer.sh")],
      {
        encoding: "utf-8",
        env: {
          ...process.env,
          PATH: `${bin}:${process.env.PATH}`,
          GH_AUTH_SKIP: "1",
          GH_FIXTURE_DIR: fixture,
          GH_BIN: join(bin, "gh"),
          TEST_NOW: String(now),
          TZ: "UTC",
          FACTORY_REPOS: "owner/repo",
          FACTORY_RECLAIM_DRY_RUN: "false",
          RECLAIMER_MAX_ATTEMPTS: String(maxAttempts),
          RECLAIMER_COOLDOWN_H: String(cooldownHours),
          FAIL_COMMENTS: failComments,
          FAIL_PR: failPr,
          OPEN_PR: openPr,
        },
      }
    );
  } catch (error) {
    output = error.stdout?.toString() ?? "";
  }
  const actions = readFileSync(join(fixture, "actions.log"), "utf-8")
    .trim()
    .split("\n")
    .filter(Boolean);
  rmSync(fixture, { recursive: true, force: true });
  return { actions, output };
};

it("matches the shell reclaimer for deterministic stubbed GitHub reads and action boundaries", () => {
  const issues = [
    { number: 1, title: "excluded", labels: [{ name: "factory/queued" }] },
    {
      number: 2,
      title: "PR read failed",
      labels: [{ name: "factory/failed" }],
    },
    {
      number: 3,
      title: "comments failed",
      labels: [{ name: "factory/failed" }],
    },
    { number: 4, title: "23:59 old", labels: [{ name: "factory/failed" }] },
    {
      number: 5,
      title: "exact cooldown",
      labels: [{ name: "factory/failed" }],
    },
    { number: 6, title: "not reached", labels: [{ name: "factory/failed" }] },
  ];
  const comments = {
    3: [marker(3, ago(48))],
    4: [marker(4, ago(23, 59))],
    5: [marker(5, ago(24))],
    6: [marker(6, ago(48))],
  };
  const shell = shellScenario({
    comments,
    failComments: "3",
    failPr: "2",
    issues,
  });
  const observedCandidates = [
    observed(candidate(1, ["factory/queued"], "excluded")),
    {
      ...observed(candidate(2, ["factory/failed"], "PR read failed")),
      openPullRequest: { _tag: "failure" },
    },
    {
      ...observed(candidate(3, ["factory/failed"], "comments failed")),
      comments: { _tag: "failure" },
    },
    observed(candidate(4, ["factory/failed"], "23:59 old"), {
      comments: comments[4],
    }),
    observed(candidate(5, ["factory/failed"], "exact cooldown"), {
      comments: comments[5],
    }),
    observed(candidate(6, ["factory/failed"], "not reached"), {
      comments: comments[6],
    }),
  ];
  const typed = plan([
    { repo: "owner/repo", candidates: success(observedCandidates) },
  ]);
  assert.deepEqual(shell.actions, [`requeue:${typed.action?.issue}`]);
  assert.deepEqual(typed.action, {
    issue: 5,
    kind: "requeue",
    reason: "attempt 1/4, last run 24h ago",
    repo: "owner/repo",
  });
});

it("matches shell stuck actions, skips unreadable data, and leaves failed listings unchanged", () => {
  const openPrIssues = [
    { number: 20, title: "open PR", labels: [{ name: "factory/failed" }] },
    { number: 21, title: "later", labels: [{ name: "factory/failed" }] },
  ];
  const shellOpenPr = shellScenario({ issues: openPrIssues, openPr: "20" });
  const typedOpenPr = plan([
    {
      repo: "owner/repo",
      candidates: success([
        observed(candidate(20), { openPullRequest: true }),
        observed(candidate(21)),
      ]),
    },
  ]);
  assert.deepEqual(shellOpenPr.actions, [`stuck:${typedOpenPr.action?.issue}`]);
  assert.equal(typedOpenPr.action?.issue, 20);

  const failedComments = shellScenario({
    comments: { 22: [marker(22, ago(80))] },
    failComments: "22",
    issues: [
      {
        number: 22,
        title: "comment read",
        labels: [{ name: "factory/failed" }],
      },
    ],
  });
  assert.deepEqual(failedComments.actions, []);
  const typedFailedComments = plan([
    {
      repo: "owner/repo",
      candidates: success([
        {
          ...observed(candidate(22)),
          comments: { _tag: "failure" },
        },
      ]),
    },
  ]);
  assert.equal(typedFailedComments.skipped[0]?.reason, "comments-read-failed");

  const failedListing = shellScenario({
    failListing: true,
    issues: [
      {
        number: 23,
        title: "unreadable list",
        labels: [{ name: "factory/failed" }],
      },
    ],
  });
  assert.deepEqual(failedListing.actions, []);
});
