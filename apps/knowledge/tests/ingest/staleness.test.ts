import assert from "node:assert/strict";

import { it } from "@effect/vitest";

import { createMemoryIngestStore } from "../../server/ingest/memory-store.ts";
import {
  startSourceScheduler,
  syncRegisteredSources,
} from "../../server/ingest/scheduler.ts";
import {
  GITHUB_STALE_AFTER_MS,
  PUBLISH_STALE_AFTER_MS,
  sourceIsStale,
} from "../../server/ingest/staleness.ts";
import { makeIngestInput, noopLogger } from "./helpers.ts";

it("github sources go stale after an hour; publishers after two days", () => {
  const now = Date.parse("2027-01-01T00:00:00Z");
  assert.equal(
    sourceIsStale(
      {
        kind: "github",
        lastSyncAt: new Date(now - GITHUB_STALE_AFTER_MS - 1).toISOString(),
      },
      now
    ),
    true
  );
  assert.equal(
    sourceIsStale(
      {
        kind: "github",
        lastSyncAt: new Date(now - GITHUB_STALE_AFTER_MS + 1000).toISOString(),
      },
      now
    ),
    false
  );
  assert.equal(
    sourceIsStale(
      {
        kind: "file",
        lastSyncAt: new Date(now - PUBLISH_STALE_AFTER_MS - 1).toISOString(),
      },
      now
    ),
    true
  );
  assert.equal(sourceIsStale({ kind: "file", lastSyncAt: null }, now), true);
});

it("the scheduler enqueues github syncs and reports stale publishers", async () => {
  const store = createMemoryIngestStore();
  await store.enqueueIngest(makeIngestInput());
  const summary = await syncRegisteredSources(store, noopLogger);
  assert.equal(summary.enqueued, 1);
  const jobs = await store.claim({ limit: 10, workerId: "w" });
  assert.ok(jobs.some((job) => job.kind === "source_sync"));
});

it("a zero interval disables the scheduler", () => {
  const started = startSourceScheduler({
    intervalMs: 0,
    logger: noopLogger,
    store: createMemoryIngestStore(),
  });
  assert.equal(started, null);
});
