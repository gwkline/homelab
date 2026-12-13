import { it } from "@effect/vitest";
import { Result, Schema } from "effect";
import { assert } from "vitest";

import type { FactoryRunEvent, FactoryRunState } from "../src/factory-run.ts";
import {
  FactoryRun,
  FactoryRunList,
  FactoryRunProfile,
  FactoryRunProfileEntry,
  FactoryRunSummary,
  FactoryRunTarget,
  FactoryRunTransition,
  FactoryRunTransitions,
  factoryRunNextState,
} from "../src/factory-run.ts";

const decodeProfile = Schema.decodeUnknownResult(FactoryRunProfile);
const encodeProfile = Schema.encodeSync(FactoryRunProfile);
const decodeProfileEntry = Schema.decodeUnknownResult(FactoryRunProfileEntry);
const encodeProfileEntry = Schema.encodeSync(FactoryRunProfileEntry);
const decodeTarget = Schema.decodeUnknownResult(FactoryRunTarget);
const encodeTarget = Schema.encodeSync(FactoryRunTarget);
const decodeSummary = Schema.decodeUnknownResult(FactoryRunSummary);
const encodeSummary = Schema.encodeSync(FactoryRunSummary);
const decodeList = Schema.decodeUnknownResult(FactoryRunList);
const encodeList = Schema.encodeSync(FactoryRunList);
const decodeRun = Schema.decodeUnknownResult(FactoryRun);
const encodeRun = Schema.encodeSync(FactoryRun);
const decodeTransition = Schema.decodeUnknownResult(FactoryRunTransition);
const encodeTransition = Schema.encodeSync(FactoryRunTransition);

// The two profiles the cluster applies (deploy/factory/base/profile-*.yaml),
// with their resources and capability sets unchanged.
const codePrProfile = {
  activeDeadlineSeconds: 3600,
  backoffLimit: 0,
  capabilities: ["git", "node", "rust", "python", "public-https"],
  image: "ghcr.io/gwkline/homelab/factory/worker:latest",
  name: "code-pr",
  priorityClassName: "homelab-batch",
  resources: {
    limits: { cpu: "2", "ephemeral-storage": "16Gi", memory: "12Gi" },
    requests: { cpu: "500m", "ephemeral-storage": "2Gi", memory: "512Mi" },
  },
  serviceAccount: "factory-worker",
  ttlSecondsAfterFinished: 86_400,
  workSizeLimit: "12Gi",
} as const;

const securityProfile = {
  activeDeadlineSeconds: 3600,
  backoffLimit: 0,
  capabilities: ["git", "scanners", "public-https"],
  image: "ghcr.io/gwkline/homelab/factory/security:latest",
  name: "security",
  priorityClassName: "homelab-batch",
  resources: {
    limits: { cpu: "2", "ephemeral-storage": "8Gi", memory: "4Gi" },
    requests: { cpu: "500m", "ephemeral-storage": "1Gi", memory: "512Mi" },
  },
  serviceAccount: "factory-security",
  ttlSecondsAfterFinished: 86_400,
  workSizeLimit: "4Gi",
} as const;

// Run detail before the orchestrator claims it: the collector has queued
// the issue, so no marker or Job exists yet.
const queuedRun = {
  artifacts: {
    logTail: null,
    pr: null,
    report: null,
    runComment: null,
  },
  issue: 53,
  jobs: [],
  profile: null,
  repo: "gwkline/homelab",
  requestedBy: null,
  state: "queued",
  title: "Port the dispatcher timer to the ledger",
  url: "https://github.com/gwkline/homelab/issues/53",
} as const;

// A panel-dispatched run with a worker Job still active.
const runningRun = {
  artifacts: {
    logTail: null,
    pr: null,
    report: null,
    runComment: "https://github.com/gwkline/homelab/issues/53#issuecomment-1",
  },
  issue: 53,
  jobs: [{ name: "factory-issue-53-1796776267", status: "running" }],
  profile: "code-pr",
  repo: "gwkline/homelab",
  requestedBy: "hermes",
  state: "running",
  title: "Port the dispatcher timer to the ledger",
  url: "https://github.com/gwkline/homelab/issues/53",
} as const;

// A published run whose marker carries the artifacts; the Job has finished.
const publishedRun = {
  artifacts: {
    logTail: "FAIL src/dispatcher.test.ts > timer\n  expected 1 to be 2",
    pr: "https://github.com/gwkline/homelab/pull/54",
    report: '{"success":true,"tests":"passed","base_sha":"abc123"}',
    runComment: "https://github.com/gwkline/homelab/issues/53#issuecomment-1",
  },
  issue: 53,
  jobs: [{ name: "factory-issue-53-1796776267", status: "complete" }],
  profile: "code-pr",
  repo: "gwkline/homelab",
  requestedBy: "t3code",
  state: "published",
  title: "Port the dispatcher timer to the ledger",
  url: "https://github.com/gwkline/homelab/issues/53",
} as const;

const summary = {
  issue: 53,
  state: "needs-review",
  title: "Port the dispatcher timer to the ledger",
  updatedAt: "2026-12-09T00:31:07Z",
  url: "https://github.com/gwkline/homelab/issues/53",
} as const;

const staleSummary = {
  issue: 54,
  state: "failed",
  title: "Bump the collector timeout",
  updatedAt: null,
  url: "https://github.com/gwkline/homelab/issues/54",
} as const;

const mistyped = (base: object, patch: Readonly<Record<string, unknown>>) => ({
  ...base,
  ...patch,
});

const runStates: readonly FactoryRunState[] = [
  "queued",
  "running",
  "published",
  "needs-review",
  "failed",
  "cancelled",
];

const runEvents: readonly FactoryRunEvent[] = [
  "cancel",
  "claim",
  "fail",
  "publish",
  "requeue",
  "request-review",
];

it("profiles round-trip through decode and encode", () => {
  for (const sample of [codePrProfile, securityProfile]) {
    const decoded = Result.getOrThrow(decodeProfile(sample));
    assert.deepEqual(encodeProfile(decoded), sample);
  }
});

it("profile entries and targets round-trip through decode and encode", () => {
  const entry = {
    description:
      "Ephemeral coding worker: labeled issue → tested change → draft PR",
    name: "code-pr",
  } as const;
  const target = { issue: 53, repo: "gwkline/homelab" } as const;
  assert.deepEqual(
    encodeProfileEntry(Result.getOrThrow(decodeProfileEntry(entry))),
    entry
  );
  assert.deepEqual(
    encodeTarget(Result.getOrThrow(decodeTarget(target))),
    target
  );
});

it("run summaries round-trip through decode and encode", () => {
  for (const sample of [summary, staleSummary]) {
    const decoded = Result.getOrThrow(decodeSummary(sample));
    assert.deepEqual(encodeSummary(decoded), sample);
  }
});

it("run lists round-trip through decode and encode", () => {
  const sample = {
    repo: "gwkline/homelab",
    runs: [summary, staleSummary],
  } as const;
  const decoded = Result.getOrThrow(decodeList(sample));
  assert.deepEqual(encodeList(decoded), sample);
});

it("run details round-trip through decode and encode", () => {
  for (const sample of [queuedRun, runningRun, publishedRun]) {
    const decoded = Result.getOrThrow(decodeRun(sample));
    assert.deepEqual(encodeRun(decoded), sample);
  }
});

it("run transitions round-trip through decode and encode", () => {
  for (const sample of FactoryRunTransitions) {
    const decoded = Result.getOrThrow(decodeTransition(sample));
    assert.deepEqual(encodeTransition(decoded), sample);
  }
});

it("refuses an issue number that cannot be a ledger row", () => {
  for (const issue of [0, -1, 1.5, 10_000_001, "53", null]) {
    assert.isTrue(
      Result.isFailure(decodeTarget({ issue, repo: "gwkline/homelab" }))
    );
  }
});

it("refuses a repo the ledger cannot name", () => {
  for (const repo of [
    "",
    "homelab",
    "gwkline/",
    "/homelab",
    "gwkline/homelab/extra",
    "bad repo/name",
  ]) {
    assert.isTrue(Result.isFailure(decodeTarget({ issue: 53, repo })));
  }
});

it("refuses a run state or Job status the ledger does not define", () => {
  assert.isTrue(
    Result.isFailure(decodeRun(mistyped(runningRun, { state: "done" })))
  );
  assert.isTrue(
    Result.isFailure(
      decodeRun(
        mistyped(runningRun, {
          jobs: [{ name: "factory-issue-53", status: "unknown" }],
        })
      )
    )
  );
});

it("refuses a profile with an impossible deadline or count", () => {
  for (const patch of [
    { activeDeadlineSeconds: -1 },
    { activeDeadlineSeconds: 3600.5 },
    { backoffLimit: -1 },
    { ttlSecondsAfterFinished: -1 },
    { name: "review" },
    { resources: { limits: { cpu: 2 }, requests: {} } },
    { capabilities: "git" },
  ]) {
    assert.isTrue(
      Result.isFailure(decodeProfile(mistyped(codePrProfile, patch)))
    );
  }
});

it("moves a Run only along the transitions the ledger permits", () => {
  for (const from of runStates) {
    for (const event of runEvents) {
      const next = factoryRunNextState(from, event);
      const allowed = FactoryRunTransitions.some(
        (transition) => transition.from === from && transition.event === event
      );
      assert.equal(next === null, !allowed, `${from} --${event}-->`);
    }
  }
  assert.equal(factoryRunNextState("queued", "claim"), "running");
  assert.equal(factoryRunNextState("running", "publish"), "published");
  assert.equal(
    factoryRunNextState("published", "request-review"),
    "needs-review"
  );
  assert.equal(factoryRunNextState("failed", "requeue"), "queued");
  assert.isNull(factoryRunNextState("published", "cancel"));
  assert.isNull(factoryRunNextState("needs-review", "requeue"));
});
