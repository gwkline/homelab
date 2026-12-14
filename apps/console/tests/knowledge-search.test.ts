import { it } from "@effect/vitest";
import { Effect } from "effect";
import { expect } from "vitest";

import type { KnowledgeSearchFetch } from "../server/src/knowledge/knowledge-search.ts";
import { makeKnowledgeSearch } from "../server/src/knowledge/knowledge-search.ts";

const config = {
  apiBase: "https://knowledge.example.test",
  namespace: "console-docs",
  token: "synthetic-search-token",
};

const hit = {
  anchors: [{ type: "heading", value: "Synthetic heading" }],
  chunkId: "fixture-chunk",
  documentId: "fixture-document",
  namespace: "console-docs",
  provenance: {
    ingestedAt: "2026-01-01T00:00:00Z",
    ingestionEventId: "fixture-ingestion-event",
  },
  scores: {
    bm25: null,
    fused: { rank: 1, score: 0.92 },
    vector: null,
  },
  source: {
    kind: "github",
    path: "docs/guide.md",
    sourceId: "example/homelab",
    url: "https://github.com/example/homelab/blob/abcdef1234567/docs/guide.md",
  },
  tags: ["synthetic"],
  text: "Synthetic cited passage.",
  title: "Synthetic guide",
  version: {
    commit: "abcdef1234567",
    createdAt: "2026-01-01T00:00:00Z",
    status: "current",
    versionId: "fixture-version",
  },
};

const makeResponse = (results: readonly unknown[] = [hit]) =>
  Response.json({
    mode: "hybrid",
    namespace: "console-docs",
    results,
    runId: "synthetic-run-id",
    topK: 10,
    totalCandidates: results.length,
  });

const search = (fetcher: KnowledgeSearchFetch, timeoutMs?: number) =>
  makeKnowledgeSearch(
    config,
    fetcher,
    timeoutMs
  )({
    mode: "hybrid",
    query: "synthetic query",
    topK: 5,
  });

it.effect("Knowledge search uses fixed POST and safe citation projection", () =>
  Effect.gen(function* () {
    let calledUrl = "";
    let calledInit: RequestInit | undefined;
    const result = yield* search((url, init) => {
      calledUrl = url;
      calledInit = init;
      return Promise.resolve(makeResponse());
    });

    expect(calledUrl).toBe("https://knowledge.example.test/v1/search");
    expect(new URL(calledUrl).search).toBe("");
    expect(calledInit?.method).toBe("POST");
    expect(calledInit?.redirect).toBe("error");
    expect(calledInit?.headers).toMatchObject({
      authorization: "Bearer synthetic-search-token",
      "content-type": "application/json",
    });
    expect(String(calledInit?.body)).toBe(
      '{"mode":"hybrid","namespace":"console-docs","query":"synthetic query","topK":5}'
    );
    expect(result._tag).toBe("available");
    if (result._tag !== "available") {
      return;
    }
    expect(result.response.hits).toHaveLength(1);
    expect(result.response.hits[0]?.sourceHref).toBe(
      "https://github.com/example/homelab/blob/abcdef1234567/docs/guide.md"
    );
    expect(Object.keys(result.response.hits[0] ?? {}).toSorted()).toEqual([
      "anchors",
      "fusedRank",
      "fusedScore",
      "namespace",
      "sourceHref",
      "sourceId",
      "sourceKind",
      "sourcePath",
      "text",
      "title",
      "versionCommit",
      "versionStatus",
    ]);
  })
);

it.effect(
  "Knowledge search fails closed for missing, denied and invalid results",
  () =>
    Effect.gen(function* () {
      const unconfigured = yield* makeKnowledgeSearch({
        ...config,
        token: undefined,
      })({
        mode: "hybrid",
        query: "synthetic query",
        topK: 5,
      });
      const denied = yield* search(() =>
        Promise.resolve(
          new Response("synthetic private error", { status: 403 })
        )
      );
      const malformed = yield* search(() =>
        Promise.resolve(new Response("not json"))
      );
      const wrongNamespace = yield* search(() =>
        Promise.resolve(
          Response.json({
            mode: "hybrid",
            namespace: "other",
            results: [hit],
            runId: "synthetic-run-id",
            topK: 10,
            totalCandidates: 1,
          })
        )
      );

      expect(unconfigured._tag).toBe("unconfigured");
      expect(denied._tag).toBe("denied");
      expect(malformed._tag).toBe("unavailable");
      expect(wrongNamespace._tag).toBe("unavailable");
      expect(Object.keys(denied)).toEqual(["_tag"]);
    })
);

it.effect("Knowledge search rejects oversized streamed bodies", () =>
  Effect.gen(function* () {
    const oversized = yield* search(() =>
      Promise.resolve(new Response("x".repeat(600 * 1024)))
    );
    expect(oversized._tag).toBe("unavailable");
  })
);

it.live("Knowledge search aborts a request that exceeds its time bound", () =>
  Effect.gen(function* () {
    let aborted = false;
    const result = yield* search(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener(
            "abort",
            () => {
              aborted = true;
              reject(new Error("synthetic cancellation"));
            },
            { once: true }
          );
        }),
      10
    );
    expect(result._tag).toBe("unavailable");
    expect(aborted).toBe(true);
  })
);

it.effect("Knowledge search omits noncanonical source URLs", () =>
  Effect.gen(function* () {
    const unsafeHit = {
      ...hit,
      source: {
        ...hit.source,
        url: "https://github.com.attacker.example/example/homelab",
      },
    };
    const result = yield* search(() =>
      Promise.resolve(makeResponse([unsafeHit]))
    );
    expect(result._tag).toBe("available");
    if (result._tag === "available") {
      expect(result.response.hits[0]?.sourceHref).toBeNull();
    }
  })
);
