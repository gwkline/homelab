import { it } from "@effect/vitest";
import { Cause, Effect, Exit } from "effect";
import { assert } from "vitest";

import { MetricsError } from "../../errors.ts";
import {
  VictoriaMetricsClientDown,
  VictoriaMetricsClientFake,
} from "../fake.ts";
import { VictoriaMetricsClient } from "../victoriametrics.ts";

const series = [
  {
    labels: { node: "server" },
    samples: [{ at: 1_700_000_000_000, value: 3.2 }],
  },
];

const firstMetricsError = <A>(
  effect: Effect.Effect<A, MetricsError>
): Effect.Effect<MetricsError> =>
  Effect.flatMap(Effect.exit(effect), (result) => {
    if (Exit.isSuccess(result)) {
      return Effect.die(new Error("expected a failure"));
    }
    const error = Cause.squash(result.cause);
    if (error instanceof MetricsError) {
      return Effect.succeed(error);
    }
    return Effect.die(new Error("expected a typed failure"));
  });

it.effect("the fake answers the series it was given", () =>
  Effect.gen(function* () {
    const client = yield* VictoriaMetricsClient;
    const answered = yield* client.queryRange({
      endSeconds: 60,
      promql: "up",
      startSeconds: 0,
      stepSeconds: 60,
    });
    assert.deepEqual(answered, series);
    const values = yield* client.labelValues({ label: "node" });
    assert.deepEqual(values, ["server"]);
    const missing = yield* client.labelValues({ label: "pod" });
    assert.deepEqual(missing, []);
  }).pipe(
    Effect.provide(
      VictoriaMetricsClientFake({
        labelValues: { node: ["server"] },
        series,
      })
    )
  )
);

it.effect("the down layer fails every query as a query error", () =>
  Effect.gen(function* () {
    const client = yield* VictoriaMetricsClient;
    const error = yield* firstMetricsError(
      client.queryRange({
        endSeconds: 60,
        promql: "up",
        startSeconds: 0,
        stepSeconds: 60,
      })
    );
    assert.deepEqual(error.kind, "query");
    const labelError = yield* firstMetricsError(
      client.labelValues({ label: "node" })
    );
    assert.deepEqual(labelError.kind, "query");
  }).pipe(Effect.provide(VictoriaMetricsClientDown))
);
