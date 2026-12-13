import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Schema } from "effect";

import { createApp } from "../src/app.ts";
import { createEmbed, makeEmbedder } from "../src/embed.ts";
import type { Logger } from "../src/log.ts";

/**
 * Opt-in smoke test against the real model on disk; skipped otherwise:
 *
 *   KNOWLEDGE_EMBEDDER_MODEL_DIR=./model npm test -w apps/knowledge-embedder
 *
 * It drives the two surfaces the image ships exactly as the container runs
 * them: the scoped transformers service in src/embed.ts, and the
 * OpenAI-compatible HTTP app in src/app.ts. Fetch the model with the command
 * in the app README first. CI has no model and stays on the app-level tests.
 */
const modelDir = process.env.KNOWLEDGE_EMBEDDER_MODEL_DIR;

const MODEL = "BAAI/bge-small-en-v1.5";
const DIMS = 384;

const noop = (): void => {};

const logger: Logger = { error: noop, info: noop, warn: noop };

const skip =
  modelDir === undefined
    ? "opt-in: set KNOWLEDGE_EMBEDDER_MODEL_DIR to a local model checkout to run"
    : false;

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

test(
  "smoke: the scoped embedder embeds, normalizes, and truncates at 512 tokens",
  { skip },
  async () => {
    const { batch, truncated } = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* buildEmbedder() {
          const embedder = yield* makeEmbedder({ modelDir: modelDir ?? "" });
          return {
            batch: yield* embedder.embed([
              "A man is eating food.",
              "A person is consuming a meal.",
              "The stock market rallied today.",
            ]),
            // Inputs past the tokenizer's 512-token limit are truncated, so
            // the same text repeated past the limit embeds identically.
            truncated: yield* embedder.embed([
              "database ".repeat(600),
              "database ".repeat(1500),
            ]),
          };
        })
      )
    );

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
  }
);

test(
  "smoke: the HTTP surface serves /healthz, /readyz, and /embeddings",
  { skip },
  async () => {
    const app = createApp({
      embed: await createEmbed(modelDir ?? ""),
      isReady: () => true,
      logger,
      maxBatch: 3,
      model: MODEL,
    });
    try {
      assert.equal((await app.request("/healthz")).status, 200);
      assert.equal((await app.request("/readyz")).status, 200);

      const res = await app.request("/embeddings", {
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
      await app.dispose();
    }
  }
);
