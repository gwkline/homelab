import assert from "node:assert/strict";

import { it } from "@effect/vitest";

import {
  reconcileFailureReason,
  reconcileGithubSources,
} from "../../server/ingest/reconcile.ts";

const start = Date.parse("2026-11-01T00:00:00Z");
const source = {
  kind: "github",
  lastSyncAt: new Date(start - 60_000).toISOString(),
  namespace: "ops",
  sourceId: "repo",
};
const limits = {
  jobTimeoutMs: 3000,
  maxFailures: 0,
  maxStalenessSeconds: 120,
  namespace: "ops",
};
const fixture = (
  status: string,
  sources: readonly (Omit<typeof source, "lastSyncAt"> & {
    lastSyncAt: string | null;
  })[] = [
    source,
    { ...source, kind: "file", sourceId: "notes" },
    { ...source, namespace: "other", sourceId: "another-repo" },
  ]
) => {
  let time = start;
  const requests: string[] = [];
  const fetcher: typeof fetch = (url, init) => {
    assert.equal(
      new Headers(init?.headers).get("authorization"),
      "Bearer fixture"
    );
    const path = new URL(String(url)).pathname;
    requests.push(`${init?.method} ${path}`);
    if (path === "/v1/sources") {
      return Promise.resolve(Response.json({ sources }));
    }
    const state = init?.method === "POST" ? "pending" : status;
    return Promise.resolve(
      Response.json({
        finishedAt: state === "succeeded" ? new Date(time).toISOString() : null,
        jobId: "job-1",
        kind: "source_sync",
        namespace: "ops",
        sourceId: "repo",
        status: state,
      })
    );
  };
  return {
    client: {
      baseUrl: "http://ingest.example",
      fetcher,
      now: () => time,
      pause: (ms: number) => {
        time += ms;
        return Promise.resolve();
      },
      token: "fixture",
    },
    requests,
  };
};

it("syncs only GitHub sources in scope and accepts newly fresh jobs", async () => {
  const { client, requests } = fixture("succeeded");
  const summary = await reconcileGithubSources(client, limits);
  assert.equal(summary.ok, true);
  assert.equal(summary.failed, 0);
  assert.equal(summary.stale, 0);
  assert.deepEqual(requests, [
    "GET /v1/sources",
    "POST /v1/sources/repo/sync",
    "GET /v1/sync-jobs/job-1",
  ]);
});

it("a failed job counts against the failure budget independently of freshness", async () => {
  const { client } = fixture("dead");
  const denied = await reconcileGithubSources(client, limits);
  assert.equal(denied.failed, 1);
  assert.equal(denied.stale, 0);
  assert.equal(denied.ok, false);
  const tolerated = await reconcileGithubSources(client, {
    ...limits,
    maxFailures: 1,
  });
  assert.equal(tolerated.ok, true);
});

it("missing or stale syncs fail the freshness budget even with failures allowed", async () => {
  for (const lastSyncAt of [null, "2026-10-31T23:57:00Z"]) {
    const { client } = fixture("dead", [{ ...source, lastSyncAt }]);
    const summary = await reconcileGithubSources(client, {
      ...limits,
      maxFailures: 1,
    });
    assert.equal(summary.stale, 1);
    assert.equal(summary.ok, false);
  }
});

it("retryable jobs are polled only until the deadline", async () => {
  const { client, requests } = fixture("retryable");
  const summary = await reconcileGithubSources(client, limits);
  assert.equal(summary.results[0]?.status, "timeout");
  assert.equal(summary.failed, 1);
  assert.equal(summary.ok, false);
  assert.equal(
    requests.filter((path) => path === "GET /v1/sync-jobs/job-1").length,
    2
  );
});

it("an empty registered corpus has no failed or stale sources", async () => {
  const { client, requests } = fixture("succeeded", []);
  const summary = await reconcileGithubSources(client, limits);
  assert.equal(summary.ok, true);
  assert.deepEqual(summary.results, []);
  assert.deepEqual(requests, ["GET /v1/sources"]);
});

const refused = () =>
  Object.assign(new TypeError("Unable to connect"), { code: "ECONNREFUSED" });

it("a refused first connection is retried until the ingest service answers", async () => {
  const { client, requests } = fixture("succeeded");
  let refusals = 2;
  const fetcher: typeof fetch = (url, init) => {
    if (refusals > 0) {
      refusals -= 1;
      return Promise.reject(refused());
    }
    return client.fetcher(url, init);
  };
  const summary = await reconcileGithubSources({ ...client, fetcher }, limits);
  assert.equal(summary.ok, true);
  assert.equal(requests[0], "GET /v1/sources");
});

it("gives up once the connect window closes and names the cause", async () => {
  const { client } = fixture("succeeded");
  let attempts = 0;
  const fetcher: typeof fetch = () => {
    attempts += 1;
    return Promise.reject(refused());
  };
  const failure = await reconcileGithubSources(
    { ...client, fetcher },
    limits
  ).catch((error: unknown) => error);
  // One attempt, then one every two seconds of the 30-second window.
  assert.equal(attempts, 16);
  assert.equal(
    reconcileFailureReason(failure),
    "ingest unreachable (ECONNREFUSED)"
  );
});

it("an HTTP error is not retried and reports only its status", async () => {
  const { client } = fixture("succeeded");
  let attempts = 0;
  const fetcher: typeof fetch = () => {
    attempts += 1;
    return Promise.resolve(Response.json({ secret: "body" }, { status: 503 }));
  };
  const failure = await reconcileGithubSources(
    { ...client, fetcher },
    limits
  ).catch((error: unknown) => error);
  assert.equal(attempts, 1);
  assert.equal(reconcileFailureReason(failure), "ingest responded 503");
  assert.equal(
    reconcileFailureReason(
      new TypeError("fetch failed", { cause: { code: "EHOSTUNREACH" } })
    ),
    "ingest unreachable (EHOSTUNREACH)"
  );
  assert.equal(
    reconcileFailureReason(new Error("anything else")),
    "invalid configuration or ingest response"
  );
});
