// @effect-diagnostics asyncFunction:off -- loopback HTTP and filesystem fixtures
import { once } from "node:events";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import nodePath from "node:path";

import { Effect } from "effect";
import { afterEach, describe, expect, test, vi } from "vitest";

import { preparePairs, prepareReview, scorePairs } from "../src/ab-eval.ts";
import { loadConfig } from "../src/config.ts";
import { ingestCorpus, ingestRequest, readCorpus } from "../src/ingest.ts";
import {
  KnowledgeClient,
  KnowledgeClientLive,
} from "../src/knowledge-client.ts";
import { createChatClient } from "../src/llm-client.ts";
import { createRewriter } from "../src/rewrite.ts";
import { createRewriteServer } from "../src/server.ts";

const servers: Server[] = [];
const folders: string[] = [];

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
        })
    )
  );
  await Promise.all(
    folders
      .splice(0)
      .map((folder) => rm(folder, { force: true, recursive: true }))
  );
});

const listen = async (server: Server) => {
  servers.push(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Expected a TCP port");
  }
  return `http://127.0.0.1:${address.port}`;
};

const folder = async () => {
  const path = await mkdtemp(nodePath.join(tmpdir(), "write-like-test-"));
  folders.push(path);
  return path;
};

const timestamp = "2026-01-01T00:00:00Z";
const fixture = {
  anchors: [{ end: 14, start: 0, type: "offset" }],
  chunkId: "chunk-1",
  documentId: "document-1",
  namespace: "style-corpus",
  provenance: { ingestedAt: timestamp, ingestionEventId: "job-1" },
  scores: {
    bm25: { rank: 1, score: 3 },
    fused: { rank: 1, score: 0.02 },
    vector: null,
  },
  source: {
    kind: "git",
    path: "email/example.md",
    sourceId: "document-1",
    url: null,
  },
  tags: [],
  text: "Yep, let's do it. Thursday works.",
  title: "Example",
  version: {
    commit: null,
    createdAt: timestamp,
    status: "current",
    versionId: "v1",
  },
};

const fixtureToken = "rewrite-fixture-token";

const setup = async (tokenFile?: string) => {
  let searchResults = [fixture];
  let modelStatus = 200;
  const requests: {
    authorization: string | undefined;
    body: unknown;
    path: string | undefined;
  }[] = [];
  const ingested = new Set<string>();
  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const chunks: Uint8Array[] = [];
    for await (const chunk of req) {
      if (Buffer.isBuffer(chunk)) {
        chunks.push(chunk);
      }
    }
    const raw = Buffer.concat(chunks).toString("utf-8");
    requests.push({
      authorization: req.headers.authorization,
      body: raw ? JSON.parse(raw) : null,
      path: req.url,
    });
    res.setHeader("content-type", "application/json");
    switch (req.url) {
      case "/v1/search": {
        res.end(
          JSON.stringify({
            mode: "hybrid",
            namespace: "style-corpus",
            results: searchResults,
            runId: "search-1",
            topK: 5,
            totalCandidates: searchResults.length,
          })
        );
        break;
      }
      case "/v1/ingest/version": {
        const duplicate = ingested.has(raw);
        ingested.add(raw);
        res.statusCode = duplicate ? 200 : 202;
        res.end(
          JSON.stringify({
            attempts: 0,
            chunksIngested: null,
            documentsIngested: null,
            duplicate,
            enqueuedAt: timestamp,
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
          })
        );
        break;
      }
      case "/v1/chat/completions": {
        res.statusCode = modelStatus;
        res.end(
          JSON.stringify({
            choices: [{ message: { content: "Thursday works for me." } }],
          })
        );
        break;
      }
      case "/v1/models": {
        res.statusCode = modelStatus;
        res.end("{}");
        break;
      }
      default: {
        res.end("{}");
      }
    }
  };
  const upstream = await listen(
    createServer((req, res) => {
      void handle(req, res);
    })
  );
  const config = loadConfig({
    CHAT_MODEL_BASE_URL: upstream,
    KNOWLEDGE_API_TOKEN: "knowledge-fixture-token",
    KNOWLEDGE_BASE_URL: upstream,
    WRITE_LIKE_GAVIN_TOKEN: fixtureToken,
    WRITE_LIKE_GAVIN_TOKEN_FILE: tokenFile,
  });
  const knowledge = Effect.runSync(
    KnowledgeClient.pipe(Effect.provide(KnowledgeClientLive))
  ).forConfig(config);
  const chat = createChatClient(config);
  const server = await listen(
    createRewriteServer({
      readToken: config.readToken,
      ready: async () =>
        (await Effect.runPromise(knowledge.ready())) && (await chat.ready()),
      rewrite: createRewriter(config, knowledge, chat),
    })
  );
  const rewrite = (body: unknown, authenticated = true, token = fixtureToken) =>
    fetch(`${server}/v1/rewrite`, {
      body: JSON.stringify(body),
      headers: {
        ...(authenticated ? { authorization: `Bearer ${token}` } : {}),
        "content-type": "application/json",
      },
      method: "POST",
    });
  return {
    config,
    knowledge,
    requests,
    rewrite,
    server,
    setModelStatus: (status: number) => {
      modelStatus = status;
    },
    setResults: (results: typeof searchResults) => {
      searchResults = results;
    },
  };
};

describe("rewrite HTTP service", () => {
  test("retrieves in the configured namespace and returns the exact exemplars sent to the model", async () => {
    const { requests, rewrite } = await setup();
    const response = await rewrite({
      audience: "teammate",
      channel: "email",
      draft: "Can we do Thursday?",
      topK: 3,
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toMatchObject({
      citations: [
        {
          anchors: fixture.anchors,
          chunkId: fixture.chunkId,
          documentId: fixture.documentId,
          excerpt: fixture.text,
          namespace: fixture.namespace,
          scores: fixture.scores,
          source: fixture.source,
          title: fixture.title,
        },
      ],
      mode: "hybrid",
      model: "gavin-voice",
      namespace: "style-corpus",
      rewrite: "Thursday works for me.",
      runId: "search-1",
    });
    expect(requests).toEqual([
      {
        authorization: "Bearer knowledge-fixture-token",
        body: {
          namespace: "style-corpus",
          query: "email\nteammate\nCan we do Thursday?",
          topK: 3,
        },
        path: "/v1/search",
      },
      {
        authorization: undefined,
        body: {
          messages: [
            { content: expect.any(String), role: "system" },
            {
              content: JSON.stringify({
                audience: "teammate",
                channel: "email",
                draft: "Can we do Thursday?",
                examples: [fixture.text],
              }),
              role: "user",
            },
          ],
          model: "gavin-voice",
        },
        path: "/v1/chat/completions",
      },
    ]);
  });

  test("refuses unauthenticated, invalid, oversized and off-corpus inputs before any fetch", async () => {
    const { requests, rewrite } = await setup();
    expect((await rewrite({ draft: "hello" }, false)).status).toBe(401);
    expect((await rewrite({ draft: "   " })).status).toBe(400);
    expect((await rewrite({ topic: "Thursday" })).status).toBe(400);
    expect(
      (await rewrite({ draft: "hello", namespace: "personal" })).status
    ).toBe(400);
    expect((await rewrite({ draft: "x".repeat(70_000) })).status).toBe(413);
    expect(requests).toEqual([]);
  });

  test("accepts only the current mounted bearer and fails closed if the file is empty or missing", async () => {
    const path = nodePath.join(await folder(), "token");
    const initialToken = "old-fixture-token";
    const newToken = "new-fixture-token";
    await writeFile(path, initialToken);
    const { requests, rewrite } = await setup(path);
    const draft = { draft: "Thursday works for me." };

    expect((await rewrite(draft, true, initialToken)).status).toBe(200);
    await writeFile(path, `${newToken}\n`);
    expect((await rewrite(draft, true, initialToken)).status).toBe(401);
    expect((await rewrite(draft, true, newToken)).status).toBe(200);
    const forwarded = requests.length;

    await writeFile(path, " \n");
    expect((await rewrite(draft, true, newToken)).status).toBe(401);
    await rm(path);
    expect((await rewrite(draft, true, newToken)).status).toBe(401);
    expect((await rewrite(draft)).status).toBe(401);
    expect(requests).toHaveLength(forwarded);
  });

  test("reports not ready when the mounted bearer is missing or empty", async () => {
    const path = nodePath.join(await folder(), "token");
    const { server } = await setup(path);
    const ready = () => fetch(`${server}/readyz`);

    expect((await ready()).status).toBe(503);
    await writeFile(path, " \n");
    expect((await ready()).status).toBe(503);
    await writeFile(path, fixtureToken);
    expect((await ready()).status).toBe(200);
  });

  test("fails closed on empty or cross-namespace hits and reports model failure", async () => {
    const { requests, rewrite, server, setModelStatus, setResults } =
      await setup();
    setResults([]);
    expect(
      (await rewrite({ audience: "teammate", topic: "Thursday" })).status
    ).toBe(422);
    setResults([{ ...fixture, namespace: "personal" }]);
    expect((await rewrite({ draft: "Thursday" })).status).toBe(502);
    expect(requests.map(({ path }) => path)).toEqual([
      "/v1/search",
      "/v1/search",
    ]);
    setResults([fixture]);
    setModelStatus(503);
    expect((await rewrite({ draft: "Thursday" })).status).toBe(502);
    expect((await fetch(`${server}/healthz`)).status).toBe(200);
    expect((await fetch(`${server}/readyz`)).status).toBe(503);
    setModelStatus(200);
    expect((await fetch(`${server}/readyz`)).status).toBe(200);
  });
});

describe("ingestion and A/B", () => {
  test("publishes stable inline versions and reports the Knowledge duplicate response", async () => {
    const { config, knowledge, requests } = await setup();
    const path = nodePath.join(await folder(), "records.jsonl");
    const record = {
      channel: "email",
      id: "record-01",
      text: "Sounds good. Thanks.",
    };
    await writeFile(path, JSON.stringify(record));
    const records = await readCorpus(path);
    expect(
      await Effect.runPromise(ingestCorpus(config, knowledge, records))
    ).toEqual({
      duplicate: 0,
      enqueued: 1,
      jobIds: ["job-1"],
      total: 1,
    });
    expect(
      await Effect.runPromise(ingestCorpus(config, knowledge, records))
    ).toEqual({
      duplicate: 1,
      enqueued: 0,
      jobIds: ["job-1"],
      total: 1,
    });
    const body = ingestRequest(config.namespace, record);
    expect(requests).toEqual(
      Array.from({ length: 2 }, () => ({
        authorization: "Bearer knowledge-fixture-token",
        body,
        path: "/v1/ingest/version",
      }))
    );
    expect(
      ingestRequest(config.namespace, { ...record, text: "Changed." })
    ).toEqual({ ...body, content: "Changed." });
    await expect(
      Effect.runPromise(ingestCorpus(config, knowledge, [record, record]))
    ).rejects.toThrow("Duplicate style corpus identity");
    expect(
      await Effect.runPromise(ingestCorpus(config, knowledge, []))
    ).toMatchObject({
      total: 0,
    });
    await writeFile(path, "not JSON");
    await expect(readCorpus(path)).rejects.toThrow("line 1");
  });

  test("reads directory documents recursively and ignores unrelated files", async () => {
    const path = await folder();
    const email = nodePath.join(path, "email");
    await mkdir(email);
    await writeFile(nodePath.join(email, "one.md"), "See you then.");
    await writeFile(nodePath.join(email, "ignore.csv"), "nope");
    await writeFile(nodePath.join(path, "two.txt"), "Sounds good.");
    expect(await readCorpus(path)).toEqual([
      {
        channel: "email",
        id: "email/one.md",
        text: "See you then.",
        title: "one",
      },
      { channel: "writing", id: "two.txt", text: "Sounds good.", title: "two" },
    ]);
  });

  test("keeps the blind candidates separate from labels and counts light-pass votes", async () => {
    const dir = await folder();
    const input = nodePath.join(dir, "input.json");
    const pairsPath = nodePath.join(dir, "pairs.json");
    const keyPath = nodePath.join(dir, "key.json");
    const cases = [
      { id: "case-1", request: { draft: "First" }, ungrounded: "Ungrounded 1" },
      {
        id: "case-2",
        request: { draft: "Second" },
        ungrounded: "Ungrounded 2",
      },
    ];
    const rewrite = vi.fn(async () => ({ rewrite: "Grounded" }));
    await writeFile(input, JSON.stringify(cases));
    expect(await prepareReview(input, pairsPath, keyPath, rewrite)).toBe(2);
    expect(JSON.parse(await readFile(pairsPath, "utf-8"))).toEqual(
      expect.arrayContaining([
        { A: expect.any(String), B: expect.any(String), id: "case-1" },
        { A: expect.any(String), B: expect.any(String), id: "case-2" },
      ])
    );
    const { key, pairs } = await preparePairs(cases, rewrite, () => 1);
    expect(pairs[0]).toEqual({
      A: "Ungrounded 1",
      B: "Grounded",
      id: "case-1",
    });
    expect(
      scorePairs(key, [
        { id: "case-1", lightPass: true, preferred: "B" },
        { id: "case-2", lightPass: false, preferred: "neither" },
      ])
    ).toMatchObject({
      grounded: 1,
      groundedLightPass: 1,
      neither: 1,
      total: 2,
    });
    expect(() =>
      scorePairs(key, [{ id: "case-1", lightPass: false, preferred: "A" }])
    ).toThrow("every blinded pair");
    await expect(preparePairs([], rewrite)).rejects.toThrow("at least one");
  });
});
