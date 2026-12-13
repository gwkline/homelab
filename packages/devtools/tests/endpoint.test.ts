import { it } from "@effect/vitest";
import { ConfigProvider, Effect, Layer, Result } from "effect";
import { assert } from "vitest";

import { resolveEndpoint } from "../src/endpoint.ts";
import { DevToolsError } from "../src/errors.ts";

it.effect(
  "an endpoint with neither an override nor in-cluster env is a config error",
  () =>
    Effect.gen(function* () {
      const outcome = yield* Effect.result(resolveEndpoint);
      if (Result.isSuccess(outcome)) {
        assert.fail("expected a failure");
      }
      if (!(outcome.failure instanceof DevToolsError)) {
        assert.fail("expected a typed DevToolsError");
      }
      assert.equal(outcome.failure.kind, "config");
    }).pipe(
      Effect.provide(
        Layer.succeed(
          ConfigProvider.ConfigProvider,
          ConfigProvider.fromEnvRecord({})
        )
      )
    )
);
