import assert from "node:assert/strict";

import { it } from "@effect/vitest";
import { ConfigProvider, Deferred, Effect, Layer, Ref } from "effect";

import { EmbedderConfig, EmbedderConfigLive } from "../src/config.ts";
import { Embedder, embedderLayer, embedError } from "../src/embed.ts";
import type { Embed } from "../src/embed.ts";

const readConfig = (env: Record<string, string>) =>
  EmbedderConfig.pipe(
    Effect.provide(
      EmbedderConfigLive.pipe(
        Layer.provide(
          ConfigProvider.layer(
            ConfigProvider.fromEnv({ env, preserveEmptyStrings: true })
          )
        )
      )
    )
  );

it.effect(
  "parses configured values and defaults missing or blank integer settings",
  () =>
    Effect.gen(function* readConfiguredValues() {
      const config = yield* readConfig({
        KNOWLEDGE_EMBEDDER_MAX_BATCH: " ",
        KNOWLEDGE_EMBEDDER_MODEL: "custom-model",
        KNOWLEDGE_EMBEDDER_MODEL_DIR: "/local/model",
        KNOWLEDGE_EMBEDDER_PORT: "tcp://10.0.0.1:80",
        PORT: " 9090 ",
      });
      assert.deepEqual(config, {
        maxBatch: 64,
        model: "custom-model",
        modelDir: "/local/model",
        port: 9090,
        threads: 4,
      });
    })
);

it.effect("defaults an unset model directory but rejects an empty one", () =>
  Effect.gen(function* checkModelDirectory() {
    const config = yield* readConfig({});
    assert.equal(config.modelDir, "/app/model");
    const error = yield* Effect.flip(
      readConfig({ KNOWLEDGE_EMBEDDER_MODEL_DIR: "" })
    );
    assert.match(error.message, /KNOWLEDGE_EMBEDDER_MODEL_DIR/u);
  })
);

it.effect("rejects invalid integer configuration", () =>
  Effect.gen(function* rejectInvalidIntegers() {
    for (const threads of ["0", "-1", "1.5", "invalid"]) {
      const error = yield* Effect.flip(
        readConfig({ KNOWLEDGE_EMBEDDER_THREADS: threads })
      );
      assert.match(error.message, /KNOWLEDGE_EMBEDDER_THREADS/u);
    }
  })
);

it.effect(
  "publishes the loaded embedder and releases it when its layer closes",
  () =>
    Effect.gen(function* trackLifecycle() {
      const load = yield* Deferred.make<Embed>();
      const disposed = yield* Ref.make(false);
      yield* Effect.gen(function* checkReadiness() {
        const embedder = yield* Embedder;
        assert.equal(yield* embedder.isReady, false);
        const error = yield* Effect.flip(embedder.embed(["alpha"]));
        assert.equal(error.message, "model is still loading");

        yield* Deferred.succeed(load, (inputs) =>
          Effect.succeed(inputs.map((input) => [input.length]))
        );
        yield* embedder.awaitReady;
        assert.equal(yield* embedder.isReady, true);
        assert.deepEqual(yield* embedder.embed(["alpha", "bb"]), [[5], [2]]);
        assert.equal(yield* Ref.get(disposed), false);
      }).pipe(
        Effect.provide(
          embedderLayer(
            Effect.acquireRelease(Deferred.await(load), () =>
              Ref.set(disposed, true)
            )
          )
        )
      );
      assert.equal(yield* Ref.get(disposed), true);
    })
);

it.effect("surfaces load failures without claiming readiness", () =>
  Effect.gen(function* observeLoadFailure() {
    const embedder = yield* Embedder;
    const error = yield* Effect.flip(embedder.awaitReady);
    assert.equal(error.kind, "load");
    assert.equal(yield* embedder.isReady, false);
  }).pipe(
    Effect.provide(
      embedderLayer(Effect.fail(embedError("load", "missing model")))
    )
  )
);
