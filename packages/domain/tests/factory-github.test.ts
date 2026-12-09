import { it } from "@effect/vitest";
import { Result, Schema } from "effect";
import { assert } from "vitest";

import {
  FactoryCheck,
  FactoryChecks,
  FactoryIssue,
  FactoryLabel,
  FactoryPullRequest,
  FactoryRunMarker,
  FactoryWorkflow,
} from "../src/factory-github.ts";

const decodeIssue = Schema.decodeUnknownResult(FactoryIssue);
const encodeIssue = Schema.encodeSync(FactoryIssue);
const decodeCheck = Schema.decodeUnknownResult(FactoryCheck);
const encodeCheck = Schema.encodeSync(FactoryCheck);
const decodeChecks = Schema.decodeUnknownResult(FactoryChecks);
const encodeChecks = Schema.encodeSync(FactoryChecks);
const decodePullRequest = Schema.decodeUnknownResult(FactoryPullRequest);
const encodePullRequest = Schema.encodeSync(FactoryPullRequest);
const decodeMarker = Schema.decodeUnknownResult(FactoryRunMarker);
const encodeMarker = Schema.encodeSync(FactoryRunMarker);
const decodeLabel = Schema.decodeUnknownResult(FactoryLabel);
const encodeLabel = Schema.encodeSync(FactoryLabel);
const decodeWorkflow = Schema.decodeUnknownResult(FactoryWorkflow);
const encodeWorkflow = Schema.encodeSync(FactoryWorkflow);

// Rows as the GitHub REST endpoints return them: an admitted issue, a draft
// factory PR with one finished and one running check, and the run marker the
// orchestrator edits in place.
const queuedIssue = {
  authorAssociation: "OWNER",
  isPullRequest: false,
  labels: ["factory", "factory/queued", "needs:cluster"],
  number: 53,
  state: "open",
  title: "Add the factory run detail page",
  updatedAt: "2026-12-09T00:31:07Z",
  url: "https://github.com/gwkline/homelab/issues/53",
} as const;

const pullRequest = {
  checks: {
    runs: [
      {
        conclusion: "success",
        name: "ci",
        status: "completed",
        url: "https://github.com/gwkline/homelab/actions/runs/1",
      },
      {
        conclusion: null,
        name: "e2e",
        status: "in_progress",
        url: null,
      },
    ],
    verdict: "pending",
  },
  headRef: "factory/issue-53/code-pr",
  headSha: "9f2b1c4e5d6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c",
  isDraft: true,
  labels: ["factory/draft-pr"],
  linkedIssue: 53,
  number: 54,
  reviewDecision: "PENDING",
  state: "open",
  title: "Add the factory run detail page",
  url: "https://github.com/gwkline/homelab/pull/54",
} as const;

const publishedMarker = {
  issue: 53,
  logTail: null,
  model: "claude-sonnet-4-5",
  profile: "code-pr",
  prUrl: "https://github.com/gwkline/homelab/pull/54",
  report: null,
  requestedBy: "Gavin",
  startedAt: "2026-12-09T00:31:07Z",
  status: "published",
  updatedAt: "2026-12-09T00:58:44Z",
  workflow: {
    image: "ghcr.io/gwkline/homelab/factory/worker:latest",
    profile: "code-pr",
    version: "v1",
  },
} as const;

it("an admitted issue decodes as the ledger sees it", () => {
  const decoded = decodeIssue(queuedIssue);
  assert.isTrue(Result.isSuccess(decoded));
  assert.deepEqual(Result.getOrThrow(decoded), queuedIssue);
});

it("the issue endpoint's pull-request flag survives decoding", () => {
  const decoded = decodeIssue({
    ...queuedIssue,
    isPullRequest: true,
    labels: [],
    updatedAt: null,
  });
  assert.isTrue(Result.isSuccess(decoded));
  assert.isTrue(Result.getOrThrow(decoded).isPullRequest);
});

it("an issue with an unknown state fails to decode", () => {
  assert.isTrue(
    Result.isFailure(decodeIssue({ ...queuedIssue, state: "draft" }))
  );
});

it("an author association outside GitHub's set fails to decode", () => {
  assert.isTrue(
    Result.isFailure(
      decodeIssue({ ...queuedIssue, authorAssociation: "ADMIN" })
    )
  );
});

it("an issue number that cannot exist fails to decode", () => {
  for (const number of [0, -1, 1.5]) {
    assert.isTrue(
      Result.isFailure(decodeIssue({ ...queuedIssue, number })),
      String(number)
    );
  }
});

it("a check run still in progress decodes with no conclusion", () => {
  const decoded = decodeCheck({
    conclusion: null,
    name: "e2e",
    status: "in_progress",
    url: null,
  });
  assert.isTrue(Result.isSuccess(decoded));
  const check = Result.getOrThrow(decoded);
  assert.isNull(check.conclusion);
  assert.strictEqual(check.status, "in_progress");
});

it("a check conclusion outside GitHub's set fails to decode", () => {
  assert.isTrue(
    Result.isFailure(
      decodeCheck({
        conclusion: "passed",
        name: "ci",
        status: "completed",
        url: null,
      })
    )
  );
});

it("a draft factory PR with pending checks decodes", () => {
  const decoded = decodePullRequest(pullRequest);
  assert.isTrue(Result.isSuccess(decoded));
  assert.deepEqual(Result.getOrThrow(decoded), pullRequest);
});

it("a merged PR without a linked issue decodes", () => {
  const decoded = decodePullRequest({
    ...pullRequest,
    isDraft: false,
    linkedIssue: null,
    state: "merged",
  });
  assert.isTrue(Result.isSuccess(decoded));
  assert.strictEqual(Result.getOrThrow(decoded).state, "merged");
});

it("a review decision outside GitHub's set fails to decode", () => {
  assert.isTrue(
    Result.isFailure(
      decodePullRequest({ ...pullRequest, reviewDecision: "LGTM" })
    )
  );
});

it("a PR state outside GitHub's set fails to decode", () => {
  assert.isTrue(
    Result.isFailure(decodePullRequest({ ...pullRequest, state: "draft" }))
  );
});

it("a published run marker decodes", () => {
  const decoded = decodeMarker(publishedMarker);
  assert.isTrue(Result.isSuccess(decoded));
  assert.deepEqual(Result.getOrThrow(decoded), publishedMarker);
});

it("a marker status the orchestrator never writes fails to decode", () => {
  assert.isTrue(
    Result.isFailure(decodeMarker({ ...publishedMarker, status: "done" }))
  );
});

it.prop(
  "factory issues round-trip through decode and encode",
  { issue: FactoryIssue },
  ({ issue }) => {
    const decoded = Result.getOrThrow(decodeIssue(issue));
    assert.deepEqual(encodeIssue(decoded), issue);
  }
);

it.prop(
  "factory check runs round-trip through decode and encode",
  { check: FactoryCheck },
  ({ check }) => {
    const decoded = Result.getOrThrow(decodeCheck(check));
    assert.deepEqual(encodeCheck(decoded), check);
  }
);

it.prop(
  "factory check sets round-trip through decode and encode",
  { checks: FactoryChecks },
  ({ checks }) => {
    const decoded = Result.getOrThrow(decodeChecks(checks));
    assert.deepEqual(encodeChecks(decoded), checks);
  }
);

it.prop(
  "factory pull requests round-trip through decode and encode",
  { pullRequest: FactoryPullRequest },
  ({ pullRequest: sample }) => {
    const decoded = Result.getOrThrow(decodePullRequest(sample));
    assert.deepEqual(encodePullRequest(decoded), sample);
  }
);

it.prop(
  "factory run markers round-trip through decode and encode",
  { marker: FactoryRunMarker },
  ({ marker }) => {
    const decoded = Result.getOrThrow(decodeMarker(marker));
    assert.deepEqual(encodeMarker(decoded), marker);
  }
);

it.prop(
  "factory labels round-trip through decode and encode",
  { label: FactoryLabel },
  ({ label }) => {
    assert.deepEqual(encodeLabel(Result.getOrThrow(decodeLabel(label))), label);
  }
);

it.prop(
  "factory workflows round-trip through decode and encode",
  { workflow: FactoryWorkflow },
  ({ workflow }) => {
    assert.deepEqual(
      encodeWorkflow(Result.getOrThrow(decodeWorkflow(workflow))),
      workflow
    );
  }
);
