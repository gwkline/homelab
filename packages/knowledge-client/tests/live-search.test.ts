import { it } from "@effect/vitest";
import { KnowledgeClient } from "@homelab/knowledge-client/knowledge-client";
import { Effect } from "effect";
import { assert } from "vitest";

import { startFakeKnowledge } from "./fake-server.ts";
import { allSearchResponse, currentSearchResponse } from "./sample-data.ts";
import { firstKnowledgeError, session, TOKEN } from "./session.ts";

it.live("cited search validates the request, then decodes the breakdown", () =>
  Effect.gen(function* () {
    const api = yield* startFakeKnowledge([
      {
        body: currentSearchResponse,
        method: "POST",
        status: 200,
        url: "/v1/search",
      },
    ]);
    const client = yield* Effect.provide(KnowledgeClient, session(api));

    const blank = yield* firstKnowledgeError(client.search({ query: "  " }));
    assert.equal(blank.kind, "invalid-request");
    const tooMany = yield* firstKnowledgeError(
      client.search({ query: "x", topK: 9999 })
    );
    assert.equal(tooMany.kind, "invalid-request");
    const badNamespace = yield* firstKnowledgeError(
      client.search({ namespace: "Bad_Ns", query: "x" })
    );
    assert.equal(badNamespace.kind, "invalid-request");
    assert.equal(
      api.calls.length,
      0,
      "an invalid request never reaches the API"
    );

    const search = yield* client.search({
      mode: "hybrid",
      namespace: "homelab-docs",
      query: "sync jobs",
      topK: 5,
    });
    assert.equal(search.results.length, 1, "superseded hidden by default");
    const [hit] = search.results;
    assert.ok(hit !== undefined, "expected one hit");
    assert.equal(hit.chunkId, "chunk-1");
    assert.equal(hit.title, "Knowledge architecture");
    assert.equal(hit.source.path, "docs/knowledge.md");
    assert.equal(hit.version.commit, "abc1234def");
    assert.equal(hit.version.status, "current");
    assert.ok(hit.text.includes("SKIP LOCKED"), "excerpt text is exposed");
    assert.equal(hit.scores.fused.rank, 1);
    assert.ok(hit.scores.fused.score > 0);
    assert.equal(hit.scores.bm25?.rank, 2);
    assert.equal(hit.scores.vector?.rank, 1);
    assert.equal(
      hit.source.url,
      "https://github.com/gwkline/homelab/blob/abc1234/docs/knowledge.md",
      "citation URL provenance survives the boundary"
    );
    assert.equal(
      search.totalCandidates,
      1,
      "the envelope's candidate count is a reading, not the page length"
    );

    const body = api.calls[0]?.body ?? "";
    assert.include(body, '"topK":5');
    assert.include(body, '"mode":"hybrid"');
    assert.include(body, '"namespace":"homelab-docs"');
    assert.notInclude(body, '"filters"', "no superseded filter unless asked");
    assert.equal(api.calls[0]?.authorization, `Bearer ${TOKEN}`);
  })
);

it.live("superseded content is only exposed when explicitly requested", () =>
  Effect.gen(function* () {
    const api = yield* startFakeKnowledge([
      {
        body: allSearchResponse,
        method: "POST",
        status: 200,
        url: "/v1/search",
      },
    ]);
    const client = yield* Effect.provide(KnowledgeClient, session(api));

    const search = yield* client.search({
      filters: { includeSuperseded: true },
      mode: "hybrid",
      namespace: "homelab-docs",
      query: "sync jobs",
      topK: 5,
    });
    assert.equal(search.results.length, 2);
    const [, superseded] = search.results;
    assert.ok(superseded !== undefined, "expected the superseded hit");
    assert.equal(superseded.chunkId, "chunk-2");
    assert.equal(
      superseded.version.status,
      "superseded",
      "superseded content is distinguishable in the payload"
    );
    const body = api.calls[0]?.body ?? "";
    assert.include(body, '"includeSuperseded":true');
  })
);
