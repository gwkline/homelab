import { it } from "@effect/vitest";
import { DateTime, Result, Schema } from "effect";
import { assert } from "vitest";

import { JobView, viewJob } from "../src/job-view.ts";
import type { Job } from "../src/job.ts";
import { Job as JobSchema } from "../src/job.ts";

const decodeJob = Schema.decodeUnknownResult(JobSchema);
const decodeView = Schema.decodeUnknownResult(JobView);

const baseJob = {
  completionTime: null,
  conditions: [],
  created: "2026-12-09T00:20:00Z",
  images: ["ghcr.io/gwkline/homelab/factory/worker:latest"],
  labels: {},
  name: "factory-issue-7-abc",
  namespace: "sandbox",
  owner: null,
  startTime: null,
  suspend: false,
};

const makeJob = (overrides: Partial<Job> = {}): Job =>
  Result.getOrThrow(decodeJob({ ...baseJob, ...overrides }));

const now = DateTime.makeUnsafe("2026-12-09T01:00:00Z");
const nowMs = DateTime.toEpochMillis(now);

// The old view model read the clock itself; the port takes the instant from
// the caller so a test (and the server) can pin it.
const before = (ms: number): string =>
  DateTime.toDateUtc(DateTime.makeUnsafe(nowMs - ms)).toISOString();

const condition = (
  type: Job["conditions"][number]["type"],
  status: Job["conditions"][number]["status"]
): Job["conditions"][number] => ({
  lastTransitionTime: "2026-12-09T00:30:00Z",
  message: `${type} ${status}`,
  reason: type,
  status,
  type,
});

it("derives complete, failed, running and pending from the conditions and active count", () => {
  const statusOf = (overrides: Partial<Job>) =>
    viewJob(makeJob(overrides), now).status;

  assert.equal(
    statusOf({ conditions: [condition("Complete", "True")] }),
    "complete"
  );
  assert.equal(
    statusOf({ conditions: [condition("Failed", "True")] }),
    "failed"
  );
  assert.equal(statusOf({ active: 1 }), "running");
  assert.equal(statusOf({}), "pending");
  assert.equal(
    statusOf({ active: 1, conditions: [condition("Complete", "True")] }),
    "complete",
    "a terminal condition outranks a still-active pod"
  );
  assert.equal(
    statusOf({ active: 1, conditions: [condition("Failed", "False")] }),
    "running",
    "a condition that is not True does not decide the run"
  );
});

it("reads the issue number out of a factory job name, and nothing else", () => {
  const issueOf = (name: string): string | null =>
    viewJob(makeJob({ name }), now).issue;

  assert.equal(issueOf("factory-issue-7-abc"), "7");
  assert.equal(issueOf("factory-issue-007"), "007");
  assert.equal(issueOf("panel-b"), null);
  assert.equal(issueOf("factory-issue-"), null);
  assert.equal(issueOf("not-factory-issue-7"), null);
});

it("names the run kind and profile the factory labels state", () => {
  const factory = viewJob(
    makeJob({
      labels: {
        "factory.gwkline.io/profile": "code-pr",
        "factory.gwkline.io/repo": "gwkline/homelab",
      },
      name: "factory-issue-7-abc",
    }),
    now
  );
  assert.equal(factory.kind, "factory");
  assert.equal(factory.profile, "code-pr");
  assert.equal(factory.repo, "gwkline/homelab");

  const worker = viewJob(makeJob({ name: "factory-issue-8-abc" }), now);
  assert.equal(worker.kind, "factory");
  assert.equal(
    worker.profile,
    "worker",
    "a worker job omits the profile label; worker is its default"
  );

  const other = viewJob(
    makeJob({
      labels: { "factory.gwkline.io/repo": "gwkline/homelab" },
      name: "panel-b",
    }),
    now
  );
  assert.equal(other.kind, "other");
  assert.isNull(other.profile);
  assert.equal(other.repo, "gwkline/homelab");
});

it("sorts newest-first by creation epoch, with an unparseable timestamp last", () => {
  const bad = viewJob(makeJob({ created: "not-a-date", name: "j-bad" }), now);
  const views = [
    viewJob(makeJob({ created: before(3 * 86_400_000), name: "j-3d" }), now),
    viewJob(makeJob({ created: before(7_200_000), name: "j-2h" }), now),
    viewJob(makeJob({ created: before(59 * 60_000), name: "j-59m" }), now),
    viewJob(makeJob({ created: before(10 * 60_000), name: "j-10m" }), now),
    viewJob(makeJob({ created: before(9 * 60_000), name: "j-9m" }), now),
    viewJob(makeJob({ created: before(30_000), name: "j-30s" }), now),
    bad,
  ];
  const sorted = views.toSorted((a, b) => {
    if (a.createdMs === null) {
      return b.createdMs === null ? 0 : 1;
    }
    if (b.createdMs === null) {
      return -1;
    }
    return b.createdMs - a.createdMs;
  });

  // Newest-first across seconds, minutes, hours and days, including the
  // lexical traps 9m vs 10m and 2h vs 59m; an invalid timestamp sorts last.
  assert.deepEqual(
    sorted.map((view) => view.name),
    ["j-30s", "j-9m", "j-10m", "j-59m", "j-2h", "j-3d", "j-bad"]
  );
  assert.equal(bad.createdMs, null);
  assert.equal(bad.age, null);
  assert.equal(
    views.find((view) => view.name === "j-30s")?.createdMs,
    nowMs - 30_000
  );
});

it("formats age across seconds, minutes, hours and days", () => {
  const ageOf = (ms: number): string | null =>
    viewJob(makeJob({ created: before(ms) }), now).age;

  assert.equal(ageOf(30_000), "30s");
  assert.equal(ageOf(89_000), "89s");
  assert.equal(ageOf(90_000), "2m");
  assert.equal(ageOf(9 * 60_000), "9m");
  assert.equal(ageOf(10 * 60_000), "10m");
  assert.equal(ageOf(59 * 60_000), "59m");
  assert.equal(ageOf(2 * 3_600_000), "2h");
  assert.equal(ageOf(3 * 86_400_000), "3d");
});

it("leaves age absent when the creation time is after the given instant", () => {
  const future = DateTime.toDateUtc(
    DateTime.makeUnsafe(nowMs + 3_600_000)
  ).toISOString();
  const view = viewJob(makeJob({ created: future }), now);

  assert.equal(view.createdMs, nowMs + 3_600_000);
  assert.isNull(
    view.age,
    "elapsed time cannot be negative, so no age is invented for it"
  );
});

it("produces only values the JobView schema accepts", () => {
  const view = viewJob(makeJob({ active: 1 }), now);
  assert.isTrue(Result.isSuccess(decodeView(view)));
});
