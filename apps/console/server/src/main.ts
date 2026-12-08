// The console server: one Kubernetes fold, the machine RPC group over
// WebSocket, and the health routes. The web app is served by vite in dev
// and by the static layer in production.
import { createServer } from "node:http";

import { NodeFileSystem, NodeHttpServer } from "@effect/platform-node";
import { MachinesRpcs } from "@homelab/api/machines";
import { KubernetesLive } from "@homelab/k8s/live";
import { VictoriaMetricsLive } from "@homelab/victoriametrics/live";
import { Effect, Layer } from "effect";
import { FetchHttpClient, HttpRouter, HttpServerResponse } from "effect/http";
import { RpcServer, RpcSerialization } from "effect/rpc";

import { MachinesRpcHandlers } from "./machines-rpc.ts";
import { MachinesState } from "./machines-state.ts";

// The fold over the live Kubernetes boundary, closed here so every
// consumer gets an R-free MachinesState; the metrics boundary rides the
// same outbound HTTP.
const MachinesStateLive = MachinesState.layer.pipe(
  Layer.provide(KubernetesLive),
  // Outbound HTTP and the node filesystem the token re-read needs.
  Layer.provide(FetchHttpClient.layer),
  Layer.provideMerge(NodeFileSystem.layer)
);

// The one dependency set both surfaces share: the fold plus metrics.
export const StateDependencies = Layer.mergeAll(
  MachinesStateLive,
  VictoriaMetricsLive
).pipe(
  Layer.provide(FetchHttpClient.layer),
  Layer.provideMerge(RpcSerialization.layerNdjson)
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
