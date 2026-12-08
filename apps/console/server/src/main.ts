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

// The fold over the Kubernetes boundary, closed here so every consumer
// gets an R-free MachinesState; the metrics boundary rides the same
// outbound HTTP.
const MachinesStateLive = Layer.unwrap(
  Effect.map(KubernetesBoundary, (boundary) =>
    MachinesState.layer.pipe(
      Layer.provide(boundary),
      // Outbound HTTP and the node filesystem the token re-read needs.
      Layer.provide(FetchHttpClient.layer),
      Layer.provideMerge(NodeFileSystem.layer)
    )
  )
);

// The one dependency set both surfaces share: the fold plus metrics.
export const StateDependencies = Layer.unwrap(
  Effect.map(MetricsBoundary, (metrics) =>
    Layer.mergeAll(MachinesStateLive, metrics).pipe(
      Layer.provide(FetchHttpClient.layer),
      Layer.provideMerge(RpcSerialization.layerNdjson)
    )
  )
);

// Probes answer without an RPC client: liveness says the process answers,
// readiness says the fold has produced machine state.
const HealthRoutes = HttpRouter.use(
  Effect.fnUntraced(function* (router) {
    yield* router.add("GET", "/healthz", HttpServerResponse.text("ok"));
    yield* router.add(
      "GET",
      "/readyz",
      Effect.flatMap(MachinesState, (state) =>
        Effect.map(state.machines, (machines) =>
          HttpServerResponse.text(`ok machines=${machines.length}`)
        )
      )
    );
  })
);

// Every dependency is closed BEFORE serve: its Request machinery tracks
// per-route requirements as opaque markers, and a marker registered for
// one service cannot be cleared by a layer providing a wider union.
export const ConsoleLayer = Layer.mergeAll(
  HealthRoutes.pipe(HttpRouter.provideRequest(MachinesStateLive)),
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
