import { it } from "@effect/vitest";
import { assert } from "vitest";

import {
  ago,
  candidate,
  marker,
  observed,
  plan,
  success,
} from "./factory-reclaimer-fixtures.ts";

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
