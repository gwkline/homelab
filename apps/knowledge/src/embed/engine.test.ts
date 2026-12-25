import assert from "node:assert/strict";

import { it } from "@effect/vitest";
import { Clock, Duration, Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";

import {
  embedChunkTexts,
  embedWithRetries,
  embeddingWorkerConfigFromEnv,
  resolveEmbeddingWorkerConfig,
} from "./engine.ts";
import {
  createFakeEmbeddingProvider,
  DEFAULT_EMBEDDING_DIMENSIONS,
  embeddingProviderError,
} from "./providers.ts";
import type { EmbeddingProvider } from "./providers.ts";

const fakeProvider = createFakeEmbeddingProvider("fake/test-model");

it.live("the worker config defaults match the published limits", () =>
  Effect.gen(function* run() {
    const config = yield* resolveEmbeddingWorkerConfig({
      provider: yield* fakeProvider,
    });
    assert.deepEqual(
      [
        config.baseDelayMs,
        config.batchSize,
        config.concurrency,
        config.dbDimensions,
        config.maxChars,
        config.maxRetries,
        config.timeoutMs,
      ],
      [250, 32, 4, DEFAULT_EMBEDDING_DIMENSIONS, 1200, 3, 30_000]
    );
  })
);

it.live("the worker config accepts every explicit limit", () =>
  Effect.gen(function* run() {
    const config = yield* resolveEmbeddingWorkerConfig({
      baseDelayMs: 5,
      batchSize: 7,
      concurrency: 3,
      maxChars: 99,
      maxRetries: 1,
      provider: yield* fakeProvider,
      timeoutMs: 250,
    });
    assert.deepEqual(
      [
        config.batchSize,
        config.concurrency,
        config.timeoutMs,
        config.maxRetries,
        config.baseDelayMs,
        config.maxChars,
        config.dbDimensions,
      ],
      [7, 3, 250, 1, 5, 99, DEFAULT_EMBEDDING_DIMENSIONS]
    );
  })
);

it.live("the worker config refuses each impossible limit by name", () =>
  Effect.gen(function* run() {
    const provider = yield* fakeProvider;
    const cases: readonly [Record<string, number>, string][] = [
      [{ batchSize: 0 }, "batchSize"],
      [{ concurrency: 0 }, "concurrency"],
      [{ timeoutMs: 0 }, "timeoutMs"],
      [{ maxRetries: -1 }, "maxRetries"],
      [{ baseDelayMs: -1 }, "baseDelayMs"],
      [{ maxChars: 0 }, "maxChars"],
      [{ dbDimensions: 0 }, "dbDimensions"],
    ];
    for (const [override, label] of cases) {
      const error = yield* Effect.flip(
        resolveEmbeddingWorkerConfig({ provider, ...override })
      );
      assert.equal(error.kind, "options", `${label} is an options error`);
      assert.match(error.message, new RegExp(label, "u"));
    }
  })
);

it.live("a provider whose width is not the column's is refused", () =>
  Effect.gen(function* run() {
    const wide = yield* createFakeEmbeddingProvider("fake/wide-model", 768);
    const wider = yield* Effect.flip(
      resolveEmbeddingWorkerConfig({ provider: wide })
    );
    assert.equal(wider.kind, "dimensions");
    assert.match(wider.message, /vector\(384\).*re-embed backfill/su);

    const mismatch = yield* Effect.flip(
      resolveEmbeddingWorkerConfig({
        dbDimensions: 1024,
        provider: yield* fakeProvider,
      })
    );
    assert.equal(mismatch.kind, "dimensions");
    assert.match(mismatch.message, /vector\(1024\)/u);
  })
);

it.live("embedChunkTexts isolates unusable inputs from usable ones", () =>
  Effect.gen(function* run() {
    const config = yield* resolveEmbeddingWorkerConfig({
      batchSize: 10,
      concurrency: 1,
      provider: yield* fakeProvider,
    });
    const { embeddings, failures } = yield* embedChunkTexts(
      ["", "   ", "real text here"],
      config
    );
    assert.equal(embeddings.size, 1);
    assert.ok(embeddings.has(2));
    assert.match(failures.get(0) ?? "", /empty/u);
    assert.match(failures.get(1) ?? "", /empty/u);
  })
);

it.live("embedChunkTexts batches in order and caps in-flight requests", () =>
  Effect.gen(function* run() {
    const base = yield* fakeProvider;
    const batches: string[][] = [];
    let inFlight = 0;
    let peak = 0;
    const provider: EmbeddingProvider = {
      ...base,
      embed: (inputs) =>
        Effect.gen(function* tracked() {
          inFlight += 1;
          peak = Math.max(peak, inFlight);
          batches.push([...inputs]);
          yield* Effect.yieldNow;
          const vectors = yield* base.embed(inputs);
          inFlight -= 1;
          return vectors;
        }),
    };
    const config = yield* resolveEmbeddingWorkerConfig({
      batchSize: 2,
      concurrency: 2,
      provider,
    });
    const { embeddings } = yield* embedChunkTexts(["a", "b", "c"], config);
    assert.deepEqual(
      batches,
      [["a", "b"], ["c"]],
      "inputs batch in order at batchSize"
    );
    assert.equal(embeddings.size, 3);
    assert.equal(embeddings.get(2)?.length, DEFAULT_EMBEDDING_DIMENSIONS);
    assert.ok(peak <= 2, `concurrency must stay <= 2, peaked at ${peak}`);
  })
);

it.live("a failed batch fails only its own inputs", () =>
  Effect.gen(function* run() {
    const base = yield* fakeProvider;
    const provider: EmbeddingProvider = {
      ...base,
      embed: (inputs) =>
        inputs.includes("poison")
          ? Effect.fail(embeddingProviderError("http", "the provider refused"))
          : base.embed(inputs),
    };
    const config = yield* resolveEmbeddingWorkerConfig({
      batchSize: 1,
      concurrency: 1,
      provider,
    });
    const { embeddings, failures } = yield* embedChunkTexts(
      ["safe", "poison", "kept"],
      config
    );
    assert.equal(embeddings.size, 2);
    assert.ok(embeddings.has(0));
    assert.ok(embeddings.has(2));
    assert.match(failures.get(1) ?? "", /after 4 attempts/u);
  })
);

it.effect(
  "embedWithRetries backs off per attempt and gives up after maxRetries",
  () =>
    Effect.gen(function* backoff() {
      const attemptTimes: number[] = [];
      const provider: EmbeddingProvider = {
        dimensions: 2,
        embed: () =>
          Effect.gen(function* failRetryably() {
            attemptTimes.push(yield* Clock.currentTimeMillis);
            return yield* embeddingProviderError("network", "aborted");
          }),
        model: "test-model",
        name: "fake",
      };
      const fiber = yield* embedWithRetries(provider, ["x"], {
        baseDelayMs: 5,
        maxRetries: 2,
        timeoutMs: 10,
      }).pipe(Effect.flip, Effect.forkChild);
      yield* Effect.yieldNow;
      yield* TestClock.adjust(Duration.millis(5));
      yield* TestClock.adjust(Duration.millis(10));
      const error = yield* Fiber.join(fiber);
      assert.equal(error.message, "aborted");
      const gaps = attemptTimes.map((time, index) =>
        index === 0 ? 0 : time - (attemptTimes[index - 1] ?? 0)
      );
      assert.deepEqual(gaps, [0, 5, 10], "exponential backoff per attempt");
    })
);

it.live("embedWithRetries does not retry a non-retryable failure", () =>
  Effect.gen(function* run() {
    let attempts = 0;
    const provider: EmbeddingProvider = {
      dimensions: 2,
      embed: () => {
        attempts += 1;
        return Effect.fail(
          embeddingProviderError("http", "the provider refused", {
            status: 400,
          })
        );
      },
      model: "test-model",
      name: "fake",
    };
    const error = yield* Effect.flip(
      embedWithRetries(provider, ["x"], { maxRetries: 5 })
    );
    assert.equal(attempts, 1, "a 4xx must not be retried");
    assert.equal(error.message, "the provider refused");
  })
);

it.live("the worker config reads its limits from the environment", () =>
  Effect.gen(function* run() {
    const provider = yield* fakeProvider;
    const config = yield* embeddingWorkerConfigFromEnv(
      {
        KNOWLEDGE_EMBEDDING_BASE_DELAY_MS: "5",
        KNOWLEDGE_EMBEDDING_BATCH_SIZE: "7",
        KNOWLEDGE_EMBEDDING_CONCURRENCY: "3",
        KNOWLEDGE_EMBEDDING_MAX_RETRIES: "1",
        KNOWLEDGE_EMBEDDING_TIMEOUT_MS: "250",
      },
      provider
    );
    assert.deepEqual(
      [
        config.baseDelayMs,
        config.batchSize,
        config.concurrency,
        config.maxRetries,
        config.timeoutMs,
      ],
      [5, 7, 3, 1, 250]
    );

    const invalid = yield* Effect.flip(
      embeddingWorkerConfigFromEnv(
        { KNOWLEDGE_EMBEDDING_BATCH_SIZE: "0" },
        provider
      )
    );
    assert.equal(invalid.kind, "options");
    assert.match(invalid.message, /KNOWLEDGE_EMBEDDING_BATCH_SIZE/u);
  })
);
