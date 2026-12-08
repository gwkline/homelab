// The console server assembled once: the fold, the machine RPC group
// over WebSocket, the health routes, and the HTTP server. The production
// and fixture entries (main.ts, dev.ts) differ only in the boundary
// layers they hand to consoleServer.
import { createServer } from "node:http";

import { NodeFileSystem, NodeHttpServer } from "@effect/platform-node";
import { MachinesRpcs } from "@homelab/api/machines";
import type { KubernetesError } from "@homelab/k8s/errors";
import type { Kubernetes } from "@homelab/k8s/kubernetes";
import type { VictoriaMetrics } from "@homelab/victoriametrics/victoriametrics";
import type { FileSystem } from "effect";
import { Config, Effect, Layer } from "effect";
import type { HttpClient } from "effect/http";
import { FetchHttpClient, HttpRouter, HttpServerResponse } from "effect/http";
import { RpcSerialization, RpcServer } from "effect/rpc";
import type { RpcSerialization as SerializationService } from "effect/rpc/RpcSerialization";

import { MachinesRpcHandlers } from "./machines-rpc.ts";
import { MachinesState } from "./machines-state.ts";

// The port answers the cluster: probes and the tailnet ingress point
// here, so it is configuration, never a constant.
const port = Config.Number("CONSOLE_PORT").pipe(Config.withDefault(8788));

// The fold over both boundaries, closed so it only ever provides
// MachinesState. It is built ONCE per server and passed to both the
// health routes and the RPC handlers; Layer memoization means one fold
// instance serves every consumer.
const foldDependencies = (
  kubernetes: Layer.Layer<
    Kubernetes,
    Config.ConfigError | KubernetesError,
    FileSystem.FileSystem | HttpClient.HttpClient
  >,
  metrics: Layer.Layer<
    VictoriaMetrics,
    Config.ConfigError,
    HttpClient.HttpClient
  >
): Layer.Layer<MachinesState, Config.ConfigError | KubernetesError> =>
  MachinesState.layer.pipe(
    Layer.provide(kubernetes),
    Layer.provide(metrics),
    // Outbound HTTP and the node filesystem the token re-read needs.
    Layer.provide(FetchHttpClient.layer),
    Layer.provideMerge(NodeFileSystem.layer)
  );

// The full dependency set the RPC group needs: the shared fold plus the
// metrics boundary and the stream serialization. The union is fine
// here — the Request-marker restriction applies only to
// provideRequest on the health routes.
// The output union stays inferred: providing it to the RPC layer is
// what closes that layer's requirements, and an annotation that erases
// the outputs would silently leave them unprovided.
const stateDependencies = (
  fold: Layer.Layer<MachinesState, Config.ConfigError | KubernetesError>,
  metrics: Layer.Layer<
    VictoriaMetrics,
    Config.ConfigError,
    HttpClient.HttpClient
  >
) =>
  Layer.mergeAll(fold, metrics).pipe(
    Layer.provide(FetchHttpClient.layer),
    Layer.provideMerge(RpcSerialization.layerNdjson)
  );

// Probes answer without an RPC client: liveness says the process answers;
// readiness says the fold is live and has actually produced state — a
// fold that never connected, or that died and left ageing data behind,
// fails the probe instead of answering ok.
const healthRoutes = (
  fold: Layer.Layer<MachinesState, Config.ConfigError | KubernetesError>
) =>
  HttpRouter.use(
    Effect.fnUntraced(function* (router) {
      yield* router.add("GET", "/healthz", HttpServerResponse.text("ok"));
      yield* router.add(
        "GET",
        "/readyz",
        Effect.flatMap(MachinesState, (state) =>
          Effect.flatMap(state.machines, (watch) =>
            Effect.succeed(
              watch.status === "live" && watch.lastUpdatedAt !== null
                ? HttpServerResponse.text(
                    `ok machines=${watch.machines.length}`
                  )
                : HttpServerResponse.text(
                    `fold ${watch.status} lastUpdatedAt=${watch.lastUpdatedAt ?? "never"}`
                  ).pipe(HttpServerResponse.setStatus(503))
            )
          )
        )
      );
    })
    // provideRequest takes the layer that provides EXACTLY the route's
    // service: its Request machinery registers one opaque marker per
    // service, and a marker for MachinesState cannot be cleared by a layer
    // providing a wider union.
  ).pipe(HttpRouter.provideRequest(fold));

// Every dependency is closed BEFORE serve: its Request machinery tracks
// per-route requirements as opaque markers, and a marker registered for
// one service cannot be cleared by a layer providing a wider union.
// The dependencies parameter carries its OUTPUT union: providing a
// layer whose declared outputs are erased would leave the RPC layer's
// requirements unprovided, silently.
const consoleLayer = (
  fold: Layer.Layer<MachinesState, Config.ConfigError | KubernetesError>,
  dependencies: Layer.Layer<
    MachinesState | SerializationService | VictoriaMetrics,
    Config.ConfigError | KubernetesError
  >
) =>
  Layer.mergeAll(
    healthRoutes(fold),
    RpcServer.layerHttp({
      group: MachinesRpcs,
      path: "/rpc",
      protocol: "websocket",
    }).pipe(Layer.provide(MachinesRpcHandlers), Layer.provide(dependencies))
  );

// The whole server. SIGTERM interrupts the launch fiber (NodeRuntime
// closes the scope); the HTTP layer's finalizer then waits out its
// grace period, sends WebSocket close frames, and ends connections.
export const consoleServer = (
  kubernetes: Layer.Layer<
    Kubernetes,
    Config.ConfigError | KubernetesError,
    FileSystem.FileSystem | HttpClient.HttpClient
  >,
  metrics: Layer.Layer<
    VictoriaMetrics,
    Config.ConfigError,
    HttpClient.HttpClient
  >
) =>
  Layer.unwrap(
    Effect.map(port, (listenPort) => {
      const fold = foldDependencies(kubernetes, metrics);
      return Layer.provide(
        HttpRouter.serve(consoleLayer(fold, stateDependencies(fold, metrics))),
        NodeHttpServer.layerServer(createServer, {
          // WebSockets get a close frame (1001) and stragglers are
          // ended after the wait; the default 20 seconds is longer
          // than a browser client needs to notice and reconnect
          // elsewhere.
          gracefulShutdownTimeout: "10 seconds",
          port: listenPort,
        })
      );
    })
  );
