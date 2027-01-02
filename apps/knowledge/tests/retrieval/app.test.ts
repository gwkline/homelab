import assert from "node:assert/strict";

import { it } from "@effect/vitest";

import { createApp } from "../../server/retrieval/app.ts";
import { baseConfig } from "../../server/retrieval/config.ts";
import { MemoryStore } from "../../server/retrieval/memory-store.ts";
import type {
  MemoryDocumentInput,
  MemoryVersionInput,
} from "../../server/retrieval/memory-store.ts";
import type {
  ChannelResults,
  RetrievalStore,
  SearchOptions,
} from "../../server/retrieval/store.ts";

// These assertions pin the wire behavior: the error envelope, bearer scoping over the
// whole `/v1` surface, validation codes, the passthrough guard, and the
// operational endpoints. The search itself is the same fused store the
// existing api.test.ts drives.

const TOKEN = "retrieval-test-token-1234567890";

const version = (
  overrides: Partial<MemoryVersionInput> = {}
): MemoryVersionInput => ({
  chunks: [
    {
      anchors: [{ end: 40, start: 0, type: "offset" }],
      chunkId: "chunk-ops-1",
      tags: [],
      text: "Restart the postgres primary by deleting the pod and waiting for the operator.",
    },
    {
      anchors: [{ end: 90, start: 41, type: "offset" }],
      chunkId: "chunk-ops-2",
      tags: [],
      text: "Backups run nightly via the restic CronJob in the backup namespace.",
    },
  ],
  provenance: { ingestedAt: "2026-10-01T00:00:00Z", ingestionEventId: "evt-1" },
  version: {
    commit: "abc123",
    createdAt: "2026-10-01T00:00:00Z",
    status: "current",
    versionId: "v1",
  },
  ...overrides,
});

const documents = (): MemoryDocumentInput[] => [
  {
    documentId: "doc-ops",
    namespace: "default",
    source: {
      kind: "github",
      path: "docs/runbook.md",
      sourceId: "homelab-docs",
      url: "https://github.com/gwkline/homelab/blob/abc123/docs/runbook.md",
    },
    title: "Runbook",
    versions: [version()],
  },
];

const noopLogger = {
  debug: (): void => {},
  error: (): void => {},
  info: (): void => {},
  warn: (): void => {},
};

const harness = (
  overrides: Partial<Parameters<typeof createApp>[0]> = {}
): ReturnType<typeof createApp> =>
  createApp({
    config: baseConfig(TOKEN),
    logger: noopLogger,
    store: new MemoryStore({ documents: documents() }),
    ...overrides,
  });

const bearer = (token = TOKEN): Record<string, string> => ({
  authorization: `Bearer ${token}`,
  "content-type": "application/json",
});

const post = async (
  app: ReturnType<typeof createApp>,
  path: string,
  body: unknown,
  token = TOKEN
): Promise<Response> =>
  app.request(path, {
    body: typeof body === "string" ? body : JSON.stringify(body),
    headers: bearer(token),
    method: "POST",
  });

const envelope = async (
  response: Response
): Promise<{ code: string; message: string; runId: string | null }> => {
  const body = (await response.json()) as {
    error: { code: string; message: string; runId: string | null };
  };
  return body.error;
};

it("healthz answers without auth", async () => {
  const app = harness();
  try {
    const res = await app.request("/healthz");
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { status: "ok" });
  } finally {
    await app.dispose();
  }
});

it("a missing or unknown bearer is a 401 envelope with no run id", async () => {
  const app = harness();
  try {
    const missing = await app.request("/v1/search", {
      body: JSON.stringify({ query: "restart postgres" }),
      headers: { "content-type": "application/json" },
      method: "POST",
    });
    assert.equal(missing.status, 401);
    assert.deepEqual(await envelope(missing), {
      code: "unauthorized",
      message: "missing or invalid bearer token",
      runId: null,
    });

    const wrong = await post(app, "/v1/search", { query: "x" }, "wrong-token");
    assert.equal(wrong.status, 401);
    assert.equal((await envelope(wrong)).code, "unauthorized");
  } finally {
    await app.dispose();
  }
});

it("the scoped token cannot publish versions, ingest content, or use unknown routes", async () => {
  const searchToken = "retrieval-search-token-0987654321";
  const app = harness({
    config: baseConfig(TOKEN, { searchNamespace: "default", searchToken }),
  });
  try {
    const allowed = await post(
      app,
      "/v1/search",
      { query: "restart" },
      searchToken
    );
    assert.equal(allowed.status, 200);

    for (const [method, path] of [
      ["POST", "/v1/ingest/version"],
      ["POST", "/v1/backlog"],
      ["GET", "/v1/backlog"],
      ["POST", "/v1/ingest"],
      ["GET", "/v1/anything-added-later"],
    ] as const) {
      const res = await app.request(path, {
        headers: bearer(searchToken),
        method,
      });
      assert.equal(res.status, 403, `${method} ${path}`);
      assert.equal((await envelope(res)).code, "forbidden");
    }

    const adminUnknown = await app.request("/v1/anything-added-later", {
      headers: bearer(),
    });
    assert.equal(adminUnknown.status, 404);
    assert.equal((await envelope(adminUnknown)).code, "not_found");
  } finally {
    await app.dispose();
  }
});

it("the search token cannot search another namespace or omit its scope", async () => {
  const searchToken = "retrieval-search-token-0987654321";
  const app = harness({
    config: baseConfig(TOKEN, { searchNamespace: "personal", searchToken }),
  });
  try {
    const allowed = await post(
      app,
      "/v1/search",
      { namespace: "personal", query: "restart" },
      searchToken
    );
    assert.equal(allowed.status, 200);
    assert.equal(
      ((await allowed.json()) as { namespace: string }).namespace,
      "personal"
    );

    for (const body of [
      { namespace: "default", query: "restart" },
      { namespace: "work", query: "restart" },
      { query: "restart" },
    ]) {
      const denied = await post(app, "/v1/search", body, searchToken);
      assert.equal(denied.status, 403);
      assert.equal((await envelope(denied)).code, "forbidden");
    }
    const admin = await post(app, "/v1/search", {
      namespace: "default",
      query: "restart",
    });
    assert.equal(admin.status, 200);
  } finally {
    await app.dispose();
  }
});

it("a search token without a namespace is denied even if config validation is bypassed", async () => {
  const searchToken = "retrieval-search-token-0987654321";
  const app = harness({ config: baseConfig(TOKEN, { searchToken }) });
  try {
    const denied = await post(
      app,
      "/v1/search",
      { query: "restart" },
      searchToken
    );
    assert.equal(denied.status, 403);
  } finally {
    await app.dispose();
  }
});

it("hybrid search returns cited, ranked chunks in the contract envelope", async () => {
  const app = harness();
  try {
    const res = await post(app, "/v1/search", {
      query: "restart postgres primary",
    });
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      mode: string;
      namespace: string;
      results: {
        anchors: unknown[];
        chunkId: string;
        provenance: { ingestionEventId: string };
        source: { sourceId: string };
        version: { status: string; versionId: string };
      }[];
      runId: string;
      topK: number;
      totalCandidates: number;
    };
    assert.equal(body.mode, "hybrid");
    assert.equal(body.namespace, "default");
    assert.match(body.runId, /^run_[0-9a-f-]{36}$/u);
    assert.equal(body.topK, 5);
    assert.ok(body.totalCandidates >= 1);
    const [top] = body.results;
    assert.equal(top?.chunkId, "chunk-ops-1");
    assert.ok((top?.anchors.length ?? 0) >= 1);
    assert.equal(top?.provenance.ingestionEventId, "evt-1");
    assert.equal(top?.source.sourceId, "homelab-docs");
    assert.equal(top?.version.versionId, "v1");
    assert.equal(top?.version.status, "current");
  } finally {
    await app.dispose();
  }
});

it("validation failures are a 422 invalid_request envelope", async () => {
  const app = harness();
  try {
    const cases: unknown[] = [
      { query: "   " },
      { query: "x".repeat(2001) },
      { query: "x", topK: 9999 },
      { mode: "graph", query: "x" },
      { namespace: "Bad NS!", query: "x" },
      "{not json",
    ];
    for (const body of cases) {
      const res = await post(app, "/v1/search", body);
      assert.equal(res.status, 422, JSON.stringify(body));
      assert.equal((await envelope(res)).code, "invalid_request");
    }
  } finally {
    await app.dispose();
  }
});

it("bm25 mode never embeds and reports no vector score", async () => {
  const app = harness();
  try {
    const res = await post(app, "/v1/search", {
      mode: "bm25",
      query: "restic backups",
      topK: 1,
    });
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      mode: string;
      results: { chunkId: string; scores: { vector: unknown } }[];
    };
    assert.equal(body.mode, "bm25");
    assert.equal(body.results.length, 1);
    assert.equal(body.results[0]?.chunkId, "chunk-ops-2");
    assert.equal(body.results[0]?.scores.vector, null);
  } finally {
    await app.dispose();
  }
});

it("the request filters reach the store", async () => {
  const seen: SearchOptions[] = [];
  const store: RetrievalStore = {
    search: (options) => {
      seen.push(options);
      return Promise.resolve({ bm25: [], vector: [] } satisfies ChannelResults);
    },
  };
  const app = harness({ store });
  try {
    const res = await post(app, "/v1/search", {
      filters: {
        includeSuperseded: true,
        sourceIds: ["homelab-docs"],
        tags: ["ops"],
      },
      mode: "bm25",
      query: "restart",
    });
    assert.equal(res.status, 200);
    assert.deepEqual(seen[0]?.filters, {
      includeSuperseded: true,
      pathPrefixes: [],
      sourceIds: ["homelab-docs"],
      tags: ["ops"],
    });
  } finally {
    await app.dispose();
  }
});

it("a search beyond the deadline is a 504 timeout envelope", async () => {
  const store: RetrievalStore = {
    search: () => new Promise<ChannelResults>(() => {}),
  };
  const app = harness({
    config: baseConfig(TOKEN, { requestTimeoutMs: 10 }),
    store,
  });
  try {
    const res = await post(app, "/v1/search", { mode: "bm25", query: "slow" });
    assert.equal(res.status, 504);
    const body = await envelope(res);
    assert.equal(body.code, "timeout");
    assert.match(body.runId ?? "", /^run_/u);
  } finally {
    await app.dispose();
  }
});

it("passthrough routes without an ingest API are a 503 envelope", async () => {
  const app = harness();
  try {
    const sources = await app.request("/v1/sources", { headers: bearer() });
    assert.equal(sources.status, 503);
    assert.equal((await envelope(sources)).code, "store_unavailable");
  } finally {
    await app.dispose();
  }
});

it("readyz follows the database check; healthz does not", async () => {
  let healthy = false;
  const store: RetrievalStore = {
    ping: () =>
      healthy
        ? Promise.resolve()
        : Promise.reject(new Error("connect ECONNREFUSED")),
    search: () => Promise.resolve({ bm25: [], vector: [] }),
  };
  const app = harness({ store });
  try {
    const down = await app.request("/readyz");
    assert.equal(down.status, 503);
    assert.deepEqual(await down.json(), { status: "unavailable" });
    assert.equal((await app.request("/healthz")).status, 200);

    healthy = true;
    const up = await app.request("/readyz");
    assert.equal(up.status, 200);
    assert.deepEqual(await up.json(), { status: "ok" });
  } finally {
    await app.dispose();
  }
});

it("metrics is Prometheus text and names the vector channel state", async () => {
  const app = harness();
  try {
    const res = await app.request("/metrics");
    assert.equal(res.status, 200);
    assert.equal(
      res.headers.get("content-type"),
      "text/plain; version=0.0.4; charset=utf-8"
    );
    assert.match(await res.text(), /^knowledge_vector_search_enabled 1$/mu);
  } finally {
    await app.dispose();
  }
});

it("the OpenAPI document describes every served route", async () => {
  const app = harness();
  try {
    const res = await app.request("/openapi.json");
    assert.equal(res.status, 200);
    const doc = (await res.json()) as {
      openapi: string;
      paths: Record<string, unknown>;
    };
    assert.equal(doc.openapi, "3.1.0");
    for (const path of [
      "/v1/search",
      "/v1/sources",
      "/v1/sources/{sourceId}/sync",
      "/v1/sync-jobs/{jobId}",
      "/v1/ingest/version",
      "/v1/backlog",
      "/healthz",
      "/readyz",
      "/metrics",
    ]) {
      assert.ok(path in doc.paths, path);
    }
  } finally {
    await app.dispose();
  }
});

it("personal chunks only reach callers that ask for the personal namespace", async () => {
  const [ops] = documents();
  assert.ok(ops);
  const app = harness({
    store: new MemoryStore({
      documents: [
        ops,
        { ...ops, documentId: "doc-personal", namespace: "personal" },
      ],
    }),
  });
  const found = async (namespace?: string): Promise<string[]> => {
    const res = await post(app, "/v1/search", {
      query: "restart postgres",
      ...(namespace === undefined ? {} : { namespace }),
    });
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      results: { documentId: string }[];
    };
    return [...new Set(body.results.map((r) => r.documentId))];
  };
  try {
    assert.deepEqual(await found(), ["doc-ops"]);
    assert.deepEqual(await found("default"), ["doc-ops"]);
    assert.deepEqual(await found("homelab-docs"), []);
    assert.deepEqual(await found("personal"), ["doc-personal"]);
  } finally {
    await app.dispose();
  }
});
