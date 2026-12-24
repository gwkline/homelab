// @effect-diagnostics asyncFunction:off
// The integration harness drives Node's HTTP server, test hooks, and subprocesses.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import type { KnowledgeHit } from "@homelab/domain/knowledge";
import { Schema } from "effect";

import { KnowledgeRecord } from "../knowledge-context.ts";

const spawn = promisify(execFile);
const launcher = fileURLToPath(
  new URL("../knowledge-context.sh", import.meta.url)
);
const image = process.env.FACTORY_ORCHESTRATOR_TEST_IMAGE;
const fileToken = "fixture-file-token";
const envToken = "fixture-env-token";
const issue = {
  body: "bodysig body touches deploy/tailscale/base/serve-fixer-cm.yaml",
  number: 86,
  title: "titlesig issue",
  url: "https://github.com/gwkline/homelab/issues/86",
};

const hit = (
  chunkId: string,
  score: number,
  sourcePath: string,
  text: string
): KnowledgeHit => ({
  anchors: [{ type: "heading", value: "H" }],
  chunkId,
  documentId: `doc-${chunkId}`,
  namespace: "stub-docs",
  provenance: {
    ingestedAt: "2026-09-01T00:00:00Z",
    ingestionEventId: "ing-1",
  },
  scores: {
    bm25: { rank: 1, score: -3.2 },
    fused: { rank: 1, score },
    vector: null,
  },
  source: { kind: "file", path: sourcePath, sourceId: sourcePath, url: null },
  tags: [],
  text,
  title: `T ${chunkId}`,
  version: {
    commit: "c1",
    createdAt: "2026-09-01T00:00:00Z",
    status: "current",
    versionId: "v1",
  },
});

const titleHits = [
  hit("dup-1", 0.033, "docs/adr.md", "\u001B[32mshared chunk téxt\u001B[0m"),
  hit("unique-2", 0.03, "docs/other.md", "unique chunk two"),
  hit("low-1", 0.001, "docs/low.md", "low relevance chunk"),
];
const bodyHits = [hit("dup-1", 0.031, "docs/adr.md", "shared chunk text")];

const readBody = async (request: IncomingMessage): Promise<unknown> => {
  let text = "";
  request.setEncoding("utf-8");
  for await (const part of request) {
    text += String(part);
  }
  return JSON.parse(text);
};

type StubReply = (response: ServerResponse, count: number) => void;

const stub = async (t: TestContext, reply?: StubReply) => {
  const requests: {
    authorization: string | undefined;
    body: unknown;
    method: string | undefined;
    url: string | undefined;
  }[] = [];
  const server = createServer(async (request, response) => {
    requests.push({
      authorization: request.headers.authorization,
      body: await readBody(request),
      method: request.method,
      url: request.url,
    });
    if (reply !== undefined) {
      reply(response, requests.length);
      return;
    }
    const results = [titleHits, bodyHits][requests.length - 1] ?? [];
    response.setHeader("content-type", "application/json");
    response.end(
      JSON.stringify({
        mode: "hybrid",
        namespace: "stub-docs",
        results,
        runId: `run_stub_${requests.length}`,
        topK: 5,
        totalCandidates: results.length,
      })
    );
  });
  const close = promisify(server.close.bind(server));
  t.after(async () => {
    server.closeAllConnections();
    if (server.listening) {
      await close();
    }
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  assert.ok(address !== null && typeof address !== "string");
  return { close, requests, url: `http://127.0.0.1:${address.port}/v1/search` };
};

const invoke = async (
  t: TestContext,
  settings: Record<string, string>,
  issueRecord: object = issue
) => {
  const dir = await mkdtemp(path.join(tmpdir(), "knowledge-context-"));
  t.after(() => rm(dir, { force: true, recursive: true }));
  await writeFile(path.join(dir, "issue.json"), JSON.stringify(issueRecord));
  await writeFile(path.join(dir, "token"), " fixture-file-\ntoken\t\n");
  const root = image === undefined ? dir : "/fixture";
  const env = {
    KNOWLEDGE_TOKEN_FILE: path.join(root, "token"),
    ...settings,
  };
  const paths = [
    "gwkline/homelab",
    path.join(root, "issue.json"),
    path.join(root, "out.json"),
  ];
  const command =
    image === undefined
      ? ["sh", launcher, ...paths]
      : [
          "docker",
          "run",
          "--rm",
          "--network=host",
          "--volume",
          `${dir}:${root}`,
          ...Object.keys(env).flatMap((key) => ["--env", key]),
          "--entrypoint",
          "/bin/sh",
          image,
          "/orch/knowledge-context.sh",
          ...paths,
        ];
  const [bin, ...args] = command;
  assert.ok(bin);
  const { stderr, stdout } = await spawn(bin, args, {
    env: {
      HOME: process.env.HOME,
      NODE_COMPILE_CACHE: process.env.NODE_COMPILE_CACHE,
      PATH: process.env.PATH,
      ...env,
    },
    timeout: 10_000,
  });
  const raw = await readFile(path.join(dir, "out.json"), "utf-8");
  for (const credential of [fileToken, envToken]) {
    assert.ok(!raw.includes(credential));
    assert.ok(!stdout.includes(credential));
    assert.ok(!stderr.includes(credential));
  }
  const record = Schema.decodeUnknownSync(
    Schema.fromJsonString(KnowledgeRecord)
  )(raw);
  return { raw, record, stderr, stdout };
};

test("the shim retrieves three queries using the mounted token and writes ranked citations", async (t) => {
  const api = await stub(t);
  const { raw, record, stdout } = await invoke(t, {
    KNOWLEDGE_NAMESPACE: "stub-docs",
    KNOWLEDGE_SEARCH_URL: api.url,
  });
  assert.equal(record.status, "ok");
  assert.equal(record.error, null);
  assert.equal(record.namespace, "stub-docs");
  assert.deepEqual(
    record.citations.map((citation) => [citation.id, citation.chunk_id]),
    [
      ["K1", "dup-1"],
      ["K2", "unique-2"],
      ["K3", "low-1"],
    ]
  );
  assert.deepEqual(record.citations[0]?.retrieved_by, ["title", "body"]);
  assert.equal(record.citations[0]?.score, 0.033);
  assert.equal(record.citations[0]?.source.path, "docs/adr.md");
  assert.equal(record.citations[0]?.version.version_id, "v1");
  assert.equal(record.citations[0]?.text, "shared chunk téxt");
  assert.deepEqual(record.service_run_ids, [
    "run_stub_1",
    "run_stub_2",
    "run_stub_3",
  ]);
  assert.equal(record.retrieval.max_chunks, 8);
  assert.deepEqual(record.queries, [
    { kind: "title", query: "homelab titlesig issue", results: 3 },
    { kind: "body", query: issue.body, results: 1 },
    {
      kind: "paths",
      query: "deploy/tailscale base/serve-fixer-cm.yaml serve-fixer-cm.yaml",
      results: 0,
    },
  ]);
  assert.deepEqual(
    api.requests,
    record.queries.map((query) => ({
      authorization: `Bearer ${fileToken}`,
      body: { ...query, results: 0 },
      method: "POST",
      url: "/v1/search",
    }))
  );
  assert.match(stdout, /ok: 3 citation\(s\), 3 source\(s\), 52\/6000 chars/u);
  assert.equal(
    raw,
    await readFile(
      new URL("knowledge-context.golden.txt", import.meta.url),
      "utf-8"
    )
  );
});

for (const [setting, value, count] of [
  ["KNOWLEDGE_MIN_SCORE", "0.01", 2],
  ["KNOWLEDGE_BUDGET_CHARS", "30", 1],
  ["KNOWLEDGE_MAX_CHUNKS", "2", 2],
  ["KNOWLEDGE_MAX_SOURCES", "1", 1],
  ["KNOWLEDGE_BUDGET_CHARS", "0", 0],
] as const) {
  test(`${setting}=${value} keeps ${count} whole chunks`, async (t) => {
    const api = await stub(t);
    const { record } = await invoke(t, {
      [setting]: value,
      KNOWLEDGE_SEARCH_URL: api.url,
      KNOWLEDGE_TOKEN: envToken,
    });
    assert.equal(record.citations.length, count);
    assert.equal(record.status, count > 0 ? "ok" : "empty");
    assert.ok(
      api.requests.every(
        (request) => request.authorization === `Bearer ${envToken}`
      )
    );
  });
}

const assertFailOpen = (
  record: typeof KnowledgeRecord.Type,
  status: typeof KnowledgeRecord.Type.status,
  error: RegExp
) => {
  assert.equal(record.status, status);
  assert.match(record.error ?? "", error);
  assert.deepEqual(record.citations, []);
  assert.deepEqual(record.queries, []);
  assert.deepEqual(record.service_run_ids, []);
  assert.equal(record.retrieval.max_chunks, 8);
};

test("connection refusal fails open", async (t) => {
  const api = await stub(t);
  await api.close();
  const { record } = await invoke(t, { KNOWLEDGE_SEARCH_URL: api.url });
  assertFailOpen(record, "unavailable", /cannot reach the knowledge service/u);
});

test("HTTP 401 retains the reason but redacts reflected credentials", async (t) => {
  const api = await stub(t, (response) => {
    response
      .writeHead(401)
      .end(JSON.stringify({ error: { code: `unauthorized ${envToken}` } }));
  });
  const { record, stderr } = await invoke(t, {
    KNOWLEDGE_SEARCH_URL: api.url,
    KNOWLEDGE_TOKEN: envToken,
  });
  assertFailOpen(
    record,
    "unavailable",
    /HTTP 401 \(unauthorized \[redacted\]\)/u
  );
  assert.match(stderr, /run proceeds WITHOUT context/u);
  assert.equal(api.requests.length, 1);
});

test("the deadline covers a stalled response body", async (t) => {
  const api = await stub(t, (response) => {
    response.writeHead(200).flushHeaders();
  });
  const { record } = await invoke(t, {
    KNOWLEDGE_SEARCH_URL: api.url,
    KNOWLEDGE_TIMEOUT: "1",
  });
  assertFailOpen(record, "timeout", /query 1 exceeded 1s/u);
  assert.equal(api.requests.length, 1);
});

test("a malformed retrieval response fails open", async (t) => {
  const api = await stub(t, (response) => response.end('{"results":false}'));
  const { record } = await invoke(t, { KNOWLEDGE_SEARCH_URL: api.url });
  assertFailOpen(record, "unavailable", /unparseable response/u);
});

test("the feature is disabled when no retrieval URL is configured", async (t) => {
  const { record } = await invoke(t, {});
  assertFailOpen(record, "disabled", /KNOWLEDGE_SEARCH_URL not set/u);
});

test("missing credentials fail open without making a request", async (t) => {
  const api = await stub(t);
  const { record } = await invoke(t, {
    KNOWLEDGE_SEARCH_URL: api.url,
    KNOWLEDGE_TOKEN_FILE: "",
  });
  assertFailOpen(record, "unavailable", /no knowledge token configured/u);
  assert.deepEqual(api.requests, []);
});

test("an issue without usable query text does not make a request", async (t) => {
  const api = await stub(t);
  const { record } = await invoke(t, { KNOWLEDGE_SEARCH_URL: api.url }, {});
  assertFailOpen(record, "empty", /no usable queries/u);
  assert.deepEqual(api.requests, []);
});
