import { it } from "@effect/vitest";
import { assert } from "vitest";

import type { FactoryReclaimerObservedCandidate } from "../src/factory-reclaimer.ts";
import {
  ago,
  candidate,
  marker,
  observed,
  plan,
  success,
} from "./factory-reclaimer-fixtures.ts";
import { runReclaimer } from "./factory-reclaimer-shell-fixture.ts";

it("requeues one eligible issue after checking cooldown, attempts and PR reads", () => {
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
  const shell = runReclaimer({
    comments,
    failComments: "3",
    failPr: "2",
    issues,
  });
  const observedCandidates: FactoryReclaimerObservedCandidate[] = [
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
  assert.equal(shell.status, 0);
  assert.deepEqual(
    shell.writes
      .split("\n")
      .filter((line) => line.startsWith("issue "))
      .map((line) => line.split(" ").slice(0, 3).join(" ")),
    ["issue edit 5", "issue comment 5"]
  );
  assert.match(shell.output, /cooling down \(23h < 24h\)/u);
  assert.match(shell.writes, /factory:reclaim:5:2026-09-05T00:00:00Z/u);
  assert.notMatch(shell.trace.join("\n"), /issue-(?:1|6)\/code-pr/u);
  assert.deepEqual(typed.action, {
    issue: 5,
    kind: "requeue",
    reason: "attempt 1/4, last run 24h ago",
    repo: "owner/repo",
  });
});

it("parks open PRs, skips unreadable data, and leaves failed listings unchanged", () => {
  const openPrIssues = [
    { number: 20, title: "open PR", labels: [{ name: "factory/failed" }] },
    { number: 21, title: "later", labels: [{ name: "factory/failed" }] },
  ];
  const shellOpenPr = runReclaimer({ issues: openPrIssues, openPr: "20" });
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
  assert.match(shellOpenPr.writes, /name=factory\/stuck/u);
  assert.notMatch(shellOpenPr.trace.join("\n"), /issues\/20\/comments/u);

  const failedComments = runReclaimer({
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
  assert.equal(failedComments.status, 0);
  assert.match(failedComments.stderr, /comment read failed/u);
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

  const failedListing = runReclaimer({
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
  assert.equal(failedListing.status, 0);
  assert.match(failedListing.output, /done \(acted: 0\)/u);
});

it("parks exhausted attempts once and does not act on already labeled issues", () => {
  const issue = {
    labels: [{ name: "factory/failed" }],
    number: 30,
    title: "exhausted",
  };
  const comments = {
    30: [100, 90, 80, 70].map((hours) => marker(30, ago(hours))),
  };
  const firstTick = runReclaimer({ comments, issues: [issue] });
  assert.deepEqual(firstTick.actions, ["stuck:30"]);
  assert.match(firstTick.output, /attempts exhausted \(4\/4\): exhausted/u);
  const secondTick = runReclaimer({
    issues: [
      { ...issue, labels: [...issue.labels, { name: "factory/stuck" }] },
      {
        ...issue,
        number: 31,
        labels: [...issue.labels, { name: "factory/queued" }],
      },
    ],
  });
  assert.equal(secondTick.status, 0);
  assert.equal(secondTick.trace.length, 1);
  assert.equal(secondTick.writes, "");
  assert.match(secondTick.output, /done \(acted: 0\)/u);
});

it("dry-run makes no writes and a failed edit is never retried or followed by a comment", () => {
  const issues = [
    { labels: [{ name: "factory/failed" }], number: 32, title: "old" },
  ];
  const comments = { 32: [marker(32, ago(48))] };
  const dryRun = runReclaimer({ comments, dryRun: "true", issues });
  assert.equal(dryRun.status, 0);
  assert.equal(dryRun.writes, "");
  assert.match(dryRun.output, /would requeue owner\/repo#32/u);
  const failedWrite = runReclaimer({ comments, failEdit: true, issues });
  assert.equal(failedWrite.status, 13);
  assert.equal(
    failedWrite.trace.filter((line) => line.startsWith("issue ")).length,
    1
  );
  assert.notMatch(failedWrite.output, /done/u);
});

it("scans after authentication recovers within the retry limit", () => {
  const result = runReclaimer({ authFailures: 2, issues: [] });
  assert.equal(result.status, 0);
  assert.deepEqual(result.trace.slice(0, 3), [
    "auth status",
    "auth status",
    "auth status",
  ]);
  assert.match(result.output, /done \(acted: 0\)/u);
});

it("rejects an invalid labels-only override without calling GitHub", () => {
  const result = runReclaimer({ issues: [], labelContents: "{}" });
  assert.equal(result.status, 78);
  assert.deepEqual(result.trace, []);
  assert.match(
    result.stderr,
    /cannot read the label list from .*\/labels\.json/u
  );
});

it("returns a failed auth status after exhausting configured retries without scanning", () => {
  const result = runReclaimer({ authFailures: 3, issues: [] });
  assert.equal(result.status, 1);
  assert.deepEqual(
    result.trace,
    Array.from({ length: 3 }, () => "auth status")
  );
  assert.equal(result.stderr, "[reclaimer] gh auth failed\n");
});

it("does not requeue based on a year-only or rolled-over marker", () => {
  const issues = [33, 34].map((number) => ({
    labels: [{ name: "factory/failed" }],
    number,
    title: "invalid marker",
  }));
  const result = runReclaimer({
    issues,
    comments: {
      33: [marker(33, "2026")],
      34: [marker(34, "2026-02-30T00:00:00Z")],
    },
  });
  assert.equal(result.status, 0);
  assert.equal(result.writes, "");
  assert.match(result.output, /#33: cooling down \(0h < 24h\)/u);
  assert.match(result.output, /#34: cooling down \(0h < 24h\)/u);
});
