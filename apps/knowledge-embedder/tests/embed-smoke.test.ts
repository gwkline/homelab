import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { it } from "@effect/vitest";
import { Effect, Layer, Schema } from "effect";

import { EmbedderConfigTest } from "../src/config.ts";
import { Embedder, EmbedderLive } from "../src/embed.ts";

/**
 * Opt-in smoke test against the real model on disk; skipped otherwise:
 *
 *   KNOWLEDGE_EMBEDDER_MODEL_DIR=./model npm test -w apps/knowledge-embedder
 *
 * Fetch the model with the command in the app README first. CI has no model.
 */
const modelDir = process.env.KNOWLEDGE_EMBEDDER_MODEL_DIR;
const cwd = path.resolve(import.meta.dirname, "..");
const executable = path.join(cwd, "dist/knowledge-embedder");

const MODEL = "BAAI/bge-small-en-v1.5";
const DIMS = 384;

const cosine = (a: readonly number[], b: readonly number[]): number =>
  a.reduce((sum, value, i) => sum + value * (b[i] ?? 0), 0);

const assertUnitVector = (vector: readonly number[]): void => {
  assert.equal(vector.length, DIMS);
  const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
  assert.ok(Math.abs(norm - 1) < 1e-3, `vector not normalized: ${norm}`);
};

// The wire contract callers in apps/knowledge parse; decoded rather than
// asserted so a shape drift fails here instead of in retrieval.
const EmbedResponse = Schema.Struct({
  data: Schema.Array(
    Schema.Struct({
      embedding: Schema.Array(Schema.Finite),
      index: Schema.Int,
    })
  ),
  model: Schema.String,
  usage: Schema.Struct({
    prompt_tokens: Schema.Int,
    total_tokens: Schema.Int,
  }),
});

const test = it.skipIf(modelDir === undefined);
const testEffect = it.live.skipIf(modelDir === undefined);

it("the executable rejects invalid configuration before loading the model", async () => {
  const child = spawn(executable, {
    cwd,
    env: { ...process.env, PORT: "invalid" },
    stdio: ["ignore", "pipe", "inherit"],
  });
  let output = "";
  child.stdout.setEncoding("utf-8").on("data", (chunk: string) => {
    output += chunk;
  });
  const [code] = await once(child, "close");
  assert.equal(code, 1, output);
  assert.match(output, /"msg":"invalid configuration"/u);
});

testEffect(
  "smoke: the scoped embedder embeds, normalizes, and truncates at 512 tokens",
  () =>
    Effect.gen(function* runEmbedderSmoke() {
      const embedder = yield* Embedder;
      yield* embedder.awaitReady;
      const batch = yield* embedder.embed([
        "A man is eating food.",
        "A person is consuming a meal.",
        "The stock market rallied today.",
      ]);
      // Inputs past the tokenizer's 512-token limit are truncated, so
      // the same text repeated past the limit embeds identically.
      const truncated = yield* embedder.embed([
        "database ".repeat(600),
        "database ".repeat(1500),
      ]);

      assert.equal(batch.length, 3);
      for (const vector of batch) {
        assertUnitVector(vector);
      }
      const paraphrase = cosine(batch[0] ?? [], batch[1] ?? []);
      const unrelated = cosine(batch[0] ?? [], batch[2] ?? []);
      assert.ok(
        paraphrase > unrelated + 0.2,
        `paraphrase (${paraphrase}) should clearly beat unrelated (${unrelated})`
      );

      const similarity = cosine(truncated[0] ?? [], truncated[1] ?? []);
      assert.ok(
        similarity > 0.999,
        `inputs past the token limit must truncate identically, got ${similarity}`
      );
    }).pipe(
      Effect.provide(
        EmbedderLive.pipe(
          Layer.provide(EmbedderConfigTest({ modelDir: modelDir ?? "" }))
        )
      )
    ),
  60_000
);

test("smoke: the executable serves /healthz, /readyz, and /embeddings", async () => {
  const listener = createServer().listen(0, "127.0.0.1");
  await once(listener, "listening");
  const address = listener.address();
  listener.close();
  await once(listener, "close");
  assert.ok(address !== null && typeof address === "object");

  const child = spawn(executable, {
    cwd,
    env: {
      ...process.env,
      KNOWLEDGE_EMBEDDER_MODEL_DIR: path.resolve(modelDir ?? ""),
      KNOWLEDGE_EMBEDDER_MAX_BATCH: "3",
      KNOWLEDGE_EMBEDDER_MODEL: MODEL,
      PORT: String(address.port),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const closed = once(child, "close");
  let output = "";
  const append = (chunk: string): void => {
    output += chunk;
  };
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding("utf-8").on("data", append);
  }
  const base = `http://127.0.0.1:${address.port}`;
  const request = (route: string, init?: RequestInit) =>
    fetch(`${base}${route}`, { ...init, signal: AbortSignal.timeout(5000) });

  try {
    const deadline = Date.now() + 30_000;
    let status: number | undefined;
    while (Date.now() < deadline && child.exitCode === null) {
      status = (await request("/readyz").catch(() => null))?.status;
      if (status === 200) {
        break;
      }
      await sleep(100);
    }
    assert.equal(status, 200, output);
    assert.equal((await request("/healthz")).status, 200);

    const res = await request("/embeddings", {
      body: JSON.stringify({
        input: ["alpha", "beta", "gamma"],
        model: MODEL,
      }),
      headers: { "content-type": "application/json" },
      method: "POST",
    });
    assert.equal(res.status, 200);
    const body = await Schema.decodeUnknownPromise(EmbedResponse)(
      await res.json()
    );

    assert.equal(body.model, MODEL);
    assert.equal(body.data.length, 3);
    for (const [i, entry] of body.data.entries()) {
      assert.equal(entry.index, i);
      assertUnitVector(entry.embedding);
    }
    assert.ok(body.usage.prompt_tokens > 0);
    assert.equal(body.usage.prompt_tokens, body.usage.total_tokens);
  } finally {
    child.kill("SIGTERM");
    const [code] = await closed;
    assert.equal(code, 0, output);
  }
}, 60_000);
