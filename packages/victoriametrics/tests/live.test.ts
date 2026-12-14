// The live layer against a real in-process VictoriaMetrics: the error
// kinds stay distinct against the wire — unreachable, refused with a
// status, slow, and malformed answers each surface as themselves.
import { createServer } from "node:http";
import type { Server } from "node:http";

import { it } from "@effect/vitest";
import { MetricsError } from "@homelab/victoriametrics/errors";
import { VictoriaMetricsLive } from "@homelab/victoriametrics/live";
import { VictoriaMetrics } from "@homelab/victoriametrics/victoriametrics";
import { Cause, Effect, Exit, Layer, ConfigProvider } from "effect";
import type { Scope } from "effect";
import { FetchHttpClient } from "effect/http";
import { assert } from "vitest";

// slop: fake-server fixture machinery, not panel code
const delayResponse = setTimeout;

interface FakeVm {
  readonly port: number;
  readonly close: Effect.Effect<void>;
  readonly requests: string[];
  // One answer per request, served in order; the last repeats.
  readonly answers: {
    readonly status: number;
    readonly body: string;
    readonly delayMs?: number;
  }[];
}

const startFakeVm = (): Effect.Effect<FakeVm, never, Scope.Scope> =>
  Effect.suspend(() => {
    const answers: FakeVm["answers"] = [];
    const requests: string[] = [];
    let served = 0;
    const server: Server = createServer((request, res) => {
      let body = "";
      request.setEncoding("utf-8");
      request.on("data", (chunk: string) => {
        body += chunk;
      });
      request.on("end", () => {
        requests.push(`${request.method} ${request.url ?? ""} ${body}`);
        const answer = answers[Math.min(served, answers.length - 1)];
        served += 1;
        if (answer === undefined) {
          res.writeHead(500).end("{}");
          return;
        }
        delayResponse(() => {
          res.writeHead(answer.status, {
            "content-type": "application/json",
          });
          res.end(answer.body);
        }, answer.delayMs ?? 0);
      });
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
                port,
                requests,
                close: Effect.promise(
                  () => new Promise<void>((done) => server.close(() => done()))
                ),
                answers,
              });
            });
          })
      ),
      (api) => api.close
    );
  });

const session = (api: FakeVm, timeoutMs: number) =>
  VictoriaMetricsLive.pipe(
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

const instantBody = (value: string): string =>
  JSON.stringify({
    status: "success",
    data: { resultType: "vector", result: [{ value: [1_700_000_000, value] }] },
  });

const labeledBody = (): string =>
  JSON.stringify({
    status: "success",
    data: {
      resultType: "vector",
      result: [
        { metric: { node: "server" }, value: [1_700_000_000, "3.2"] },
        { metric: { node: "agent-1" }, value: [1_700_000_000, "1.1"] },
      ],
    },
  });

const rangeBody = (): string =>
  JSON.stringify({
    status: "success",
    data: {
      resultType: "matrix",
      result: [
        {
          metric: {
            namespace: "agents",
            persistentvolumeclaim: "cache",
            node: "server",
          },
          values: [
            [1_700_000_000, "42"],
            [1_700_000_060, "43"],
          ],
        },
      ],
    },
  });

const firstMetricsError = <A>(
  effect: Effect.Effect<A, MetricsError>
): Effect.Effect<MetricsError> =>
  Effect.flatMap(Effect.exit(effect), (result) => {
    if (Exit.isSuccess(result)) {
      return Effect.die(new Error("expected a failure"));
    }
    // The error channel is exactly MetricsError, so the squashed cause
    // is the typed failure.
    const error = Cause.squash(result.cause);
    if (error instanceof MetricsError) {
      return Effect.succeed(error);
    }
    return Effect.die(new Error("expected a typed failure"));
  });

it.live("a healthy instant query answers the scalar", () =>
  Effect.gen(function* () {
    const api = yield* startFakeVm();
    api.answers.push({ status: 200, body: instantBody("42.5") });
    const vm = yield* Effect.provide(VictoriaMetrics, session(api, 5000));
    const value = yield* vm.queryInstant({ promql: "up" });
    assert.deepEqual(value, 42.5);
    yield* api.close;
  })
);

it.live("a healthy range query answers its series", () =>
  Effect.gen(function* () {
    const api = yield* startFakeVm();
    api.answers.push({ status: 200, body: rangeBody() });
    const vm = yield* Effect.provide(VictoriaMetrics, session(api, 5000));
    const points = yield* vm.querySeries({
      promql: "up",
      startSeconds: 0,
      endSeconds: 60,
      stepSeconds: 60,
    });
    assert.deepEqual(points.length, 2);
    assert.deepEqual(points[1]?.value, 43);
    yield* api.close;
  })
);

it.live(
  "a labeled range query posts bounded parameters and preserves labels",
  () =>
    Effect.gen(function* () {
      const api = yield* startFakeVm();
      api.answers.push({ status: 200, body: rangeBody() });
      const vm = yield* Effect.provide(VictoriaMetrics, session(api, 5000));
      const series = yield* vm.querySeriesLabeled({
        promql:
          'max by (namespace, persistentvolumeclaim) (up{namespace="agents"})',
        startSeconds: 1_700_000_000,
        endSeconds: 1_700_000_060,
        stepSeconds: 60,
      });
      assert.equal(series[0]?.labels.namespace, "agents");
      assert.equal(series[0]?.samples[0]?.value, 42);
      assert.equal(api.requests.length, 1);
      assert.include(api.requests[0] ?? "", "POST /api/v1/query_range");
      assert.include(api.requests[0] ?? "", "query=");
      yield* api.close;
    })
);

it.live("an HTTP failure stays a query error with its status", () =>
  Effect.gen(function* () {
    const api = yield* startFakeVm();
    api.answers.push({ status: 503, body: "{}" });
    const vm = yield* Effect.provide(VictoriaMetrics, session(api, 5000));
    const error = yield* firstMetricsError(vm.queryInstant({ promql: "up" }));
    assert.deepEqual(error.kind, "query");
    assert.deepEqual(error.status, 503);
    yield* api.close;
  })
);

it.live("a slow answer is a timeout, not a decode failure", () =>
  Effect.gen(function* () {
    const api = yield* startFakeVm();
    api.answers.push({ status: 200, body: instantBody("1"), delayMs: 400 });
    const vm = yield* Effect.provide(VictoriaMetrics, session(api, 100));
    const error = yield* firstMetricsError(vm.queryInstant({ promql: "up" }));
    assert.deepEqual(error.kind, "query");
    assert.include(error.message, "timed out");
    yield* api.close;
  })
);

it.live("a labeled instant query answers every series with its labels", () =>
  Effect.gen(function* () {
    const api = yield* startFakeVm();
    api.answers.push({ status: 200, body: labeledBody() });
    const vm = yield* Effect.provide(VictoriaMetrics, session(api, 5000));
    const samples = yield* vm.queryInstantLabeled({ promql: "up" });
    assert.deepEqual(samples, [
      { labels: { node: "server" }, value: 3.2 },
      { labels: { node: "agent-1" }, value: 1.1 },
    ]);
    yield* api.close;
  })
);

it.live("a malformed answer is a decode error and only that", () =>
  Effect.gen(function* () {
    const api = yield* startFakeVm();
    api.answers.push({ status: 200, body: "<html>gateway error</html>" });
    const vm = yield* Effect.provide(VictoriaMetrics, session(api, 5000));
    const error = yield* firstMetricsError(vm.queryInstant({ promql: "up" }));
    assert.deepEqual(error.kind, "decode");
    yield* api.close;
  })
);
