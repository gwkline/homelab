// The live client against an in-process VictoriaMetrics: a range answer
// keeps every series and its labels, label values arrive as strings, and
// an unreachable, failing, slow or malformed source keeps its own kind.
import { createServer } from "node:http";
import type { Server } from "node:http";

import { it } from "@effect/vitest";
import { Cause, ConfigProvider, Effect, Exit, Layer } from "effect";
import type { Scope } from "effect";
import { FetchHttpClient } from "effect/http";
import { assert } from "vitest";

import { MetricsError } from "../../errors.ts";
import { VictoriaMetricsClientLive } from "../live.ts";
import { VictoriaMetricsClient } from "../victoriametrics.ts";

// slop: fake-server fixture machinery, not client code
const delayResponse = setTimeout;

interface Answer {
  readonly body: string;
  readonly delayMs?: number;
  readonly status: number;
}

interface FakeVm {
  readonly answers: Answer[];
  readonly close: Effect.Effect<void>;
  readonly port: number;
  readonly requests: string[];
}

const startFakeVm = (): Effect.Effect<FakeVm, never, Scope.Scope> =>
  Effect.suspend(() => {
    const answers: Answer[] = [];
    const requests: string[] = [];
    let served = 0;
    const server: Server = createServer((request, response) => {
      requests.push(request.url ?? "");
      const answer = answers[Math.min(served, answers.length - 1)];
      served += 1;
      if (answer === undefined) {
        response.writeHead(500).end("{}");
        return;
      }
      delayResponse(() => {
        response.writeHead(answer.status, {
          "content-type": "application/json",
        });
        response.end(answer.body);
      }, answer.delayMs ?? 0);
    });
    return Effect.acquireRelease(
      Effect.promise(
        () =>
          new Promise<FakeVm>((resolve, reject) => {
            server.once("error", reject);
            server.listen(0, "127.0.0.1", () => {
              const address = server.address();
              const port =
                typeof address === "object" && address !== null
                  ? address.port
                  : 0;
              resolve({
                answers,
                close: Effect.promise(
                  () => new Promise<void>((done) => server.close(() => done()))
                ),
                port,
                requests,
              });
            });
          })
      ),
      (api) => api.close
    );
  });

const session = (api: FakeVm, timeoutMs: number) =>
  VictoriaMetricsClientLive.pipe(
    Layer.provide(FetchHttpClient.layer),
    Layer.provide(
      Layer.succeed(
        ConfigProvider.ConfigProvider,
        ConfigProvider.fromEnvRecord({
          VICTORIA_METRICS_BASE: `http://127.0.0.1:${api.port}`,
          VICTORIA_METRICS_TIMEOUT_MS: String(timeoutMs),
        })
      )
    )
  );

const rangeBody = (): string =>
  JSON.stringify({
    data: {
      result: [
        {
          metric: { node: "server" },
          values: [
            [1_700_000_000, "3.2"],
            [1_700_000_060, "3.3"],
          ],
        },
        {
          metric: { node: "agent-1" },
          values: [[1_700_000_000, "1.1"]],
        },
      ],
      resultType: "matrix",
    },
    status: "success",
  });

const labelValuesBody = (values: readonly string[]): string =>
  JSON.stringify({ data: values, status: "success" });

const nonFiniteBody = (): string =>
  JSON.stringify({
    data: {
      result: [
        { metric: { node: "server" }, values: [[1_700_000_000, "NaN"]] },
      ],
      resultType: "matrix",
    },
    status: "success",
  });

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

it.live("a range query answers every series with its labels", () =>
  Effect.gen(function* () {
    const api = yield* startFakeVm();
    api.answers.push({ body: rangeBody(), status: 200 });
    const client = yield* Effect.provide(
      VictoriaMetricsClient,
      session(api, 5000)
    );
    const series = yield* client.queryRange({
      endSeconds: 60,
      promql: "up",
      startSeconds: 0,
      stepSeconds: 60,
    });
    assert.deepEqual(series, [
      {
        labels: { node: "server" },
        samples: [
          { at: 1_700_000_000_000, value: 3.2 },
          { at: 1_700_000_060_000, value: 3.3 },
        ],
      },
      {
        labels: { node: "agent-1" },
        samples: [{ at: 1_700_000_000_000, value: 1.1 }],
      },
    ]);
    yield* api.close;
  })
);

it.live("label values answer the list the source reports", () =>
  Effect.gen(function* () {
    const api = yield* startFakeVm();
    api.answers.push({
      body: labelValuesBody(["server", "agent-1"]),
      status: 200,
    });
    const client = yield* Effect.provide(
      VictoriaMetricsClient,
      session(api, 5000)
    );
    const values = yield* client.labelValues({ label: "node" });
    assert.deepEqual(values, ["server", "agent-1"]);
    assert.deepEqual(api.requests, ["/api/v1/label/node/values"]);
    yield* api.close;
  })
);

it.live("an HTTP failure stays a query error with its status", () =>
  Effect.gen(function* () {
    const api = yield* startFakeVm();
    api.answers.push({ body: "{}", status: 503 });
    const client = yield* Effect.provide(
      VictoriaMetricsClient,
      session(api, 5000)
    );
    const error = yield* firstMetricsError(
      client.labelValues({ label: "node" })
    );
    assert.deepEqual(error.kind, "query");
    assert.deepEqual(error.status, 503);
    yield* api.close;
  })
);

it.live("a slow answer is a timeout, not a decode failure", () =>
  Effect.gen(function* () {
    const api = yield* startFakeVm();
    api.answers.push({ body: rangeBody(), delayMs: 400, status: 200 });
    const client = yield* Effect.provide(
      VictoriaMetricsClient,
      session(api, 100)
    );
    const error = yield* firstMetricsError(
      client.queryRange({
        endSeconds: 60,
        promql: "up",
        startSeconds: 0,
        stepSeconds: 60,
      })
    );
    assert.deepEqual(error.kind, "query");
    assert.include(error.message, "timed out");
    yield* api.close;
  })
);

it.live("a malformed range answer is a decode error", () =>
  Effect.gen(function* () {
    const api = yield* startFakeVm();
    api.answers.push({ body: "<html>gateway error</html>", status: 200 });
    const client = yield* Effect.provide(
      VictoriaMetricsClient,
      session(api, 5000)
    );
    const error = yield* firstMetricsError(
      client.queryRange({
        endSeconds: 60,
        promql: "up",
        startSeconds: 0,
        stepSeconds: 60,
      })
    );
    assert.deepEqual(error.kind, "decode");
    yield* api.close;
  })
);

it.live("a non-finite sample is a decode issue, not a zero", () =>
  Effect.gen(function* () {
    const api = yield* startFakeVm();
    api.answers.push({
      body: nonFiniteBody(),
      status: 200,
    });
    const client = yield* Effect.provide(
      VictoriaMetricsClient,
      session(api, 5000)
    );
    const error = yield* firstMetricsError(
      client.queryRange({
        endSeconds: 60,
        promql: "up",
        startSeconds: 0,
        stepSeconds: 60,
      })
    );
    assert.deepEqual(error.kind, "decode");
    assert.include(error.message, "non-finite");
    yield* api.close;
  })
);
