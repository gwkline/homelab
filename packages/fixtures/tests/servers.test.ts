// The fixture servers' contract: the real boundary clients — the ones
// production uses — run unmodified against them over real sockets. If
// the wire format drifts from what a live cluster serves, these fail
// where the drift happened, not three pages downstream.
import { NodeFileSystem } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { GitHubLive } from "@homelab/github/client/live";
import { GitHubTokenFromEnv } from "@homelab/github/client/token";
import { GitHubIssues, GitHubIssuesLive } from "@homelab/github/issues";
import type {
  KubernetesError,
  NodeEvent,
  ResourceEvent,
} from "@homelab/k8s/errors";
import { Kubernetes } from "@homelab/k8s/kubernetes";
import { KubernetesLive } from "@homelab/k8s/live";
import type { ReconnectStatus } from "@homelab/k8s/reconnect";
import { MetricsError } from "@homelab/victoriametrics/errors";
import { VictoriaMetricsLive } from "@homelab/victoriametrics/live";
import { VictoriaMetrics } from "@homelab/victoriametrics/victoriametrics";
import {
  Cause,
  ConfigProvider,
  Deferred,
  Effect,
  Exit,
  Layer,
  Schema,
  Stream,
} from "effect";
import type { HttpRouter } from "effect/http";
import { FetchHttpClient, HttpClient, HttpClientResponse } from "effect/http";

import { githubRoutes } from "../src/servers/github.ts";
import { bootServer } from "../src/servers/http.ts";
import { kubernetesRoutes } from "../src/servers/kubernetes.ts";
import { lokiRoutes } from "../src/servers/loki.ts";
import { victoriaMetricsRoutes } from "../src/servers/victoriametrics.ts";
import { FIXTURE_WINDOW_START_MS } from "../src/world.ts";

const env = (record: Record<string, string>) =>
  Layer.succeed(
    ConfigProvider.ConfigProvider,
    ConfigProvider.fromEnvRecord(record)
  );

const kubernetesSession = (baseUrl: string) =>
  KubernetesLive.pipe(
    Layer.provide(FetchHttpClient.layer),
    Layer.provide(NodeFileSystem.layer),
    Layer.provide(env({ CONSOLE_K8S_BASE: baseUrl }))
  );

const metricsSession = (baseUrl: string) =>
  VictoriaMetricsLive.pipe(
    Layer.provide(FetchHttpClient.layer),
    Layer.provide(env({ VICTORIA_METRICS_BASE: baseUrl }))
  );

const githubSession = (baseUrl: string) =>
  GitHubIssuesLive.pipe(
    Layer.provide(GitHubLive),
    Layer.provide(GitHubTokenFromEnv),
    Layer.provide(FetchHttpClient.layer),
    // The fixture accepts any identity; the token is real so the
    // client sends the header a live GitHub would demand.
    Layer.provide(
      env({ GITHUB_API_BASE: baseUrl, GITHUB_TOKEN: "fixture-token" })
    )
  );

// One fixture server for the length of one assertion block: the scope
// closes it when the block ends, sockets and all.
const withServer = <A, E, R>(
  routes: Layer.Layer<never, never, HttpRouter.HttpRouter>,
  run: (baseUrl: string) => Effect.Effect<A, E, R>
): Effect.Effect<A, E, R> =>
  Effect.flatMap(
    Effect.acquireRelease(bootServer(routes), (server) => server.close),
    (server) => run(server.baseUrl)
  );

// The typed failure an effect refused to swallow: die loudly when it
// did not fail or failed with something else, so a test cannot pass on
// an accidental success or a mistyped error.
const failedWith = <A, E extends Error>(
  effect: Effect.Effect<A, E>,
  isExpected: (error: unknown) => error is E
): Effect.Effect<E> =>
  Effect.flatMap(Effect.exit(effect), (result) => {
    if (Exit.isSuccess(result)) {
      return Effect.die(new Error("expected a failure"));
    }
    const error = Cause.squash(result.cause);
    if (!isExpected(error)) {
      return Effect.die(new Error("the failure was not the expected type"));
    }
    return Effect.succeed(error);
  });

// The first event of a watch: the snapshot the fold starts from.
const snapshotOf = <A>(
  watch: Stream.Stream<ResourceEvent<A>, KubernetesError>
): Effect.Effect<readonly A[], KubernetesError> =>
  watch.pipe(
    Stream.take(1),
    Stream.runCollect,
    Effect.flatMap((events) => {
      const [sync] = events;
      if (sync === undefined || sync.type !== "SYNC") {
        return Effect.die(new Error("no snapshot in the first event"));
      }
      return Effect.succeed(sync.values);
    })
  );

const machinesSnapshot = (): Effect.Effect<
  readonly { readonly name: string; readonly ready: boolean }[],
  KubernetesError
> =>
  Effect.flatMap(Kubernetes, (k8s) => snapshotOf(k8s.watchNodes())).pipe(
    Effect.map((machines) =>
      machines.map((machine) => ({ name: machine.name, ready: machine.ready }))
    )
  );

describe("fixture servers: kubernetes", () => {
  it.live("serves the healthy world to the real k8s boundary", () =>
    withServer(kubernetesRoutes("healthy"), (baseUrl) =>
      machinesSnapshot().pipe(Effect.provide(kubernetesSession(baseUrl)))
    ).pipe(
      Effect.tap((machines) =>
        Effect.sync(() => {
          expect(machines.map((machine) => machine.name)).toEqual([
            "server",
            "agent-1",
            "agent-2",
            "agent-3",
            "build-1",
          ]);
          expect(machines.every((machine) => machine.ready)).toBe(true);
        })
      ),
      Effect.asVoid
    )
  );

  it.live("node-down: the lost machine answers NotReady", () =>
    withServer(kubernetesRoutes("node-down"), (baseUrl) =>
      machinesSnapshot().pipe(Effect.provide(kubernetesSession(baseUrl)))
    ).pipe(
      Effect.tap((machines) =>
        Effect.sync(() => {
          expect(
            machines.find((machine) => machine.name === "agent-3")?.ready
          ).toBe(false);
        })
      ),
      Effect.asVoid
    )
  );

  it.live("api-denied: the refusal surfaces as itself, not silence", () =>
    withServer(kubernetesRoutes("api-denied"), (baseUrl) =>
      Effect.gen(function* () {
        const kubernetes = yield* Kubernetes;
        const first = yield* Deferred.make<NodeEvent | ReconnectStatus>();
        const onStatus = (status: ReconnectStatus) =>
          Deferred.succeed(first, status);
        yield* Effect.forkScoped(
          Stream.runForEach(kubernetes.watchNodes({ onStatus }), (event) =>
            Deferred.succeed(first, event)
          )
        );
        expect(yield* Deferred.await(first)).toMatchObject({
          _tag: "permanent",
          reason: "the API server answered 403 for /api/v1/nodes",
        });
      }).pipe(Effect.provide(kubernetesSession(baseUrl)))
    )
  );
});

describe("fixture servers: victoria metrics", () => {
  it.live("serves the world's series to the real metrics boundary", () =>
    withServer(victoriaMetricsRoutes("healthy"), (baseUrl) =>
      Effect.flatMap(VictoriaMetrics, (metrics) =>
        metrics.querySeries({
          endSeconds: FIXTURE_WINDOW_START_MS / 1000 + 11 * 3600,
          promql:
            'avg by (node) (rate(node_cpu_seconds_total{mode!="idle"}[5m])) or node="server"',
          startSeconds: FIXTURE_WINDOW_START_MS / 1000,
          stepSeconds: 3600,
        })
      ).pipe(Effect.provide(metricsSession(baseUrl)))
    ).pipe(
      Effect.tap((series) =>
        Effect.sync(() => {
          expect(series).toHaveLength(12);
          for (const sample of series) {
            expect(sample.value).toBeGreaterThan(0);
            expect(sample.value).toBeLessThan(32);
          }
        })
      ),
      Effect.asVoid
    )
  );

  it.live("a query naming no node answers an honest empty result", () =>
    withServer(victoriaMetricsRoutes("healthy"), (baseUrl) =>
      Effect.flatMap(VictoriaMetrics, (metrics) =>
        metrics.queryInstant({ promql: 'node="no-such-node"' })
      ).pipe(Effect.provide(metricsSession(baseUrl)))
    ).pipe(
      Effect.tap((value) => Effect.sync(() => expect(value).toBeNull())),
      Effect.asVoid
    )
  );

  it.live("an unbooted server surfaces the real connection refusal", () =>
    Effect.gen(function* () {
      // Boot and close: the port that answered is now the port that
      // refuses, which is what the metrics-outage scenario leaves.
      const server = yield* bootServer(victoriaMetricsRoutes("healthy"));
      yield* server.close;
      const failure = yield* failedWith(
        Effect.flatMap(VictoriaMetrics, (metrics) =>
          metrics.queryInstant({ promql: 'node="server"' })
        ),
        (error): error is MetricsError => error instanceof MetricsError
      ).pipe(Effect.provide(metricsSession(server.baseUrl)));
      expect(failure.kind).toBe("query");
    })
  );
});

describe("fixture servers: loki", () => {
  it.live("serves the world's log lines over the wire format", () =>
    withServer(lokiRoutes("healthy"), (baseUrl) =>
      HttpClient.get(
        `${baseUrl}/loki/api/v1/query_range?query=%7Bpod%3D%22console%22%7D&start=${(FIXTURE_WINDOW_START_MS - 3_600_000) * 1_000_000}&end=${(FIXTURE_WINDOW_START_MS + 3_600_000) * 1_000_000}&limit=10`
      ).pipe(
        Effect.flatMap(
          HttpClientResponse.schemaBodyJson(
            Schema.Struct({
              data: Schema.Struct({
                result: Schema.Array(
                  Schema.Struct({
                    stream: Schema.Record(Schema.String, Schema.String),
                    values: Schema.Array(
                      Schema.Tuple([Schema.Number, Schema.String])
                    ),
                  })
                ),
              }),
              status: Schema.Literals(["success"]),
            })
          )
        ),
        Effect.tap((answer) =>
          Effect.sync(() => {
            const consoleLog = answer.data.result.find(
              (stream) => stream.stream.pod === "console"
            );
            expect(consoleLog?.values).toHaveLength(1);
            expect(consoleLog?.values[0]?.[1]).toBe("listening on :8788");
          })
        ),
        Effect.scoped,
        Effect.provide(FetchHttpClient.layer),
        Effect.asVoid
      )
    )
  );
});

describe("fixture servers: github", () => {
  it.live("serves a canned repo to the real github boundary", () =>
    withServer(githubRoutes(), (baseUrl) =>
      Effect.flatMap(GitHubIssues, (issues) =>
        issues.listIssues("gwkline/homelab")
      ).pipe(Effect.provide(githubSession(baseUrl)))
    ).pipe(
      Effect.tap((list) =>
        Effect.sync(() => {
          expect(list.items.map((issue) => issue.number)).toEqual([578, 579]);
          expect(
            list.items.find((issue) => issue.number === 579)?.isPullRequest
          ).toBe(true);
          expect(
            list.items.find((issue) => issue.number === 578)?.isPullRequest
          ).toBe(false);
        })
      ),
      Effect.asVoid
    )
  );
});
