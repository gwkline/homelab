import { NodeFileSystem } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Effect, FileSystem, Layer } from "effect";
import { FetchHttpClient } from "effect/http";

import { loadKnowledgeConfig } from "../src/config.ts";
import {
  KnowledgeClient,
  KnowledgeClientLive,
} from "../src/knowledge-client.ts";
import { runCommand } from "../src/main.ts";

const env = {
  KNOWLEDGE_API_TOKEN: "fixture-token",
  KNOWLEDGE_BASE_URL: "https://knowledge.example",
};

const knowledgeWith = (fetch: typeof globalThis.fetch) =>
  KnowledgeClientLive.pipe(
    Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fetch))
  );

const query = { namespace: "style-corpus", query: "draft", topK: 3 };

it.effect(
  "decodes a search with no hits and probes readiness without credentials",
  () => {
    const requests: { url: string; init: RequestInit | undefined }[] = [];
    const layer = knowledgeWith((url, init) => {
      requests.push({ init, url: String(url) });
      if (String(url) === "https://knowledge.example/readyz") {
        return Promise.resolve(new Response(null, { status: 503 }));
      }
      return Promise.resolve(
        Response.json({
          ...query,
          mode: "bm25",
          results: [],
          runId: "search-1",
          totalCandidates: 0,
        })
      );
    });
    return Effect.gen(function* searchAndProbe() {
      const { forConfig } = yield* KnowledgeClient;
      const knowledge = forConfig(loadKnowledgeConfig(env));
      expect(yield* knowledge.search(query)).toMatchObject({ results: [] });
      expect(yield* knowledge.ready()).toBe(false);
      const [search, probe] = requests;
      expect(search?.url).toBe("https://knowledge.example/v1/search");
      expect(probe?.url).toBe("https://knowledge.example/readyz");
      expect(search?.init?.redirect).toBe("error");
      expect(probe?.init?.redirect).toBe("error");
      expect(new Headers(search?.init?.headers).get("authorization")).toBe(
        "Bearer fixture-token"
      );
      expect(new Headers(probe?.init?.headers).has("authorization")).toBe(
        false
      );
      const body = yield* Effect.promise(() =>
        new Response(search?.init?.body).text()
      );
      expect(body).toBe(
        '{"namespace":"style-corpus","query":"draft","topK":3}'
      );
    }).pipe(Effect.provide(layer));
  }
);

it.effect.each([
  [503, "status"],
  [200, "response"],
] as const)("returns a typed search failure for HTTP %i", ([status, kind]) =>
  Effect.gen(function* searchFailure() {
    const { forConfig } = yield* KnowledgeClient;
    const knowledge = forConfig(loadKnowledgeConfig(env));
    expect(yield* Effect.flip(knowledge.search(query))).toMatchObject({
      _tag: "KnowledgeRequestError",
      kind,
      ...(status === 503 ? { status } : {}),
    });
  }).pipe(
    Effect.provide(
      knowledgeWith(() => Promise.resolve(Response.json({}, { status })))
    )
  )
);

it.effect(
  "rejects invalid arguments and missing config before using Knowledge",
  () =>
    Effect.gen(function* commandFailure() {
      expect(yield* Effect.flip(runCommand(["unknown"], {}))).toMatchObject({
        stage: "arguments",
      });
      expect(
        yield* Effect.flip(runCommand(["ingest", "unused"], {}))
      ).toMatchObject({
        stage: "configuration",
      });
    }).pipe(Effect.provide(KnowledgeClientLive))
);

it.effect(
  "ingests through the injected Knowledge layer and skips requests for an empty corpus",
  () =>
    Effect.gen(function* ingestCommand() {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* fs.makeTempFileScoped({ suffix: ".jsonl" });
      expect(yield* runCommand(["ingest", path], env)).toBe(
        '{"duplicate":0,"enqueued":0,"jobIds":[],"total":0}'
      );
      yield* fs.writeFileString(
        path,
        '{"id":"example","channel":"email","text":"Thanks."}'
      );
      expect(yield* runCommand(["ingest", path], env)).toBe(
        '{"duplicate":0,"enqueued":1,"jobIds":["job-1"],"total":1}'
      );
      yield* fs.writeFileString(path, "not JSON");
      expect(
        yield* Effect.flip(runCommand(["ingest", path], env))
      ).toMatchObject({
        stage: "corpus",
      });
    }).pipe(
      Effect.provide([
        NodeFileSystem.layer,
        knowledgeWith((url) => {
          expect(String(url)).toBe(
            "https://knowledge.example/v1/ingest/version"
          );
          return Promise.resolve(
            Response.json(
              {
                attempts: 0,
                chunksIngested: null,
                documentsIngested: null,
                duplicate: false,
                enqueuedAt: "2026-01-01T00:00:00Z",
                error: null,
                finishedAt: null,
                jobId: "job-1",
                kind: "document-version",
                maxAttempts: 5,
                namespace: "style-corpus",
                priority: 0,
                provenance: null,
                sourceId: "write-like-gavin:style-corpus",
                startedAt: null,
                status: "pending",
              },
              { status: 202 }
            )
          );
        }),
      ])
    )
);
