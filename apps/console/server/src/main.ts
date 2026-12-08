// The console server: one Kubernetes fold, the machine RPC group over
// WebSocket, and the health routes. The web app is served by vite in dev
// and by the static layer in production.
//
// CONSOLE_FIXTURE=1 swaps the live boundaries for the deterministic
// fakes: the fold, streams, and metrics answer from fixture data, so
// the UI and its screenshots run without a cluster.
import { createServer } from "node:http";

import { NodeFileSystem, NodeHttpServer } from "@effect/platform-node";
import { MachinesRpcs } from "@homelab/api/machines";
import type { KubernetesError } from "@homelab/k8s/errors";
import { KubernetesFake } from "@homelab/k8s/fake";
import type { Kubernetes } from "@homelab/k8s/kubernetes";
import { KubernetesLive } from "@homelab/k8s/live";
import { VictoriaMetricsFake } from "@homelab/victoriametrics/fake";
import { VictoriaMetricsLive } from "@homelab/victoriametrics/live";
import type { VictoriaMetrics } from "@homelab/victoriametrics/victoriametrics";
import { Config, Effect, Layer } from "effect";
import type { FileSystem } from "effect";
import type { HttpClient } from "effect/http";
import { FetchHttpClient, HttpRouter, HttpServerResponse } from "effect/http";
import { RpcServer, RpcSerialization } from "effect/rpc";

import { MachinesRpcHandlers } from "./machines-rpc.ts";
import { MachinesState } from "./machines-state.ts";

const fixtureMode = Config.String("CONSOLE_FIXTURE").pipe(
  Config.withDefault("0")
);

const KubernetesBoundary: Effect.Effect<
  Layer.Layer<
    Kubernetes,
    Config.ConfigError | KubernetesError,
    FileSystem.FileSystem | HttpClient.HttpClient
  >,
  Config.ConfigError
> = Effect.map(fixtureMode, (mode) =>
  mode === "1" ? KubernetesFake : KubernetesLive
);

const MetricsBoundary: Effect.Effect<
  Layer.Layer<VictoriaMetrics, Config.ConfigError, HttpClient.HttpClient>,
  Config.ConfigError
> = Effect.map(fixtureMode, (mode) =>
  mode === "1" ? VictoriaMetricsFake : VictoriaMetricsLive
);

// The fold over both boundaries, closed here so every consumer gets an
// R-free MachinesState; the metrics boundary rides the same outbound
// HTTP. The same boundary layers feed the RPC handlers, so a fixture
// boot and a cluster boot differ by configuration only.
export const StateDependencies = Layer.unwrap(
  Effect.map(
    Effect.all([KubernetesBoundary, MetricsBoundary]),
    ([kubernetes, metrics]) =>
      Layer.mergeAll(
        MachinesState.layer.pipe(
          Layer.provide(kubernetes),
          Layer.provide(metrics)
        ),
        metrics
      ).pipe(
        // Outbound HTTP and the node filesystem the token re-read needs.
        Layer.provide(FetchHttpClient.layer),
        Layer.provideMerge(NodeFileSystem.layer),
        Layer.provideMerge(RpcSerialization.layerNdjson)
      )
  )
);

// Probes answer without an RPC client: liveness says the process answers;
// readiness says the fold is live and has actually produced state — a
// fold that never connected, or that died and left ageing data behind,
// fails the probe instead of answering ok.
const HealthRoutes = HttpRouter.use(
  Effect.fnUntraced(function* (router) {
    yield* router.add("GET", "/healthz", HttpServerResponse.text("ok"));
    yield* router.add(
      "GET",
      "/readyz",
      Effect.flatMap(MachinesState, (state) =>
        Effect.flatMap(state.machines, (watch) =>
          Effect.succeed(
            watch.status === "live" && watch.lastUpdatedAt !== null
              ? HttpServerResponse.text(`ok machines=${watch.machines.length}`)
              : HttpServerResponse.text(
                  `fold ${watch.status} lastUpdatedAt=${watch.lastUpdatedAt ?? "never"}`
                ).pipe(HttpServerResponse.setStatus(503))
          )
        )
      )
    );
  })
);

// Every dependency is closed BEFORE serve: its Request machinery tracks
// per-route requirements as opaque markers, and a marker registered for
// one service cannot be cleared by a layer providing a wider union.
export const ConsoleLayer = Layer.mergeAll(
  HealthRoutes.pipe(HttpRouter.provideRequest(StateDependencies)),
  RpcServer.layerHttp({
    group: MachinesRpcs,
    path: "/rpc",
    protocol: "websocket",
  }).pipe(Layer.provide(MachinesRpcHandlers), Layer.provide(StateDependencies))
);

const withHttp = Layer.provide(
  HttpRouter.serve(ConsoleLayer),
  NodeHttpServer.layerServer(createServer, { port: 8788 })
);

Effect.runFork(Layer.launch(withHttp));
