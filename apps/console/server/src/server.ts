// Production and fixture entries share one server assembly.
import { createServer } from "node:http";
import nodePath from "node:path";

import { NodeFileSystem, NodeHttpServer } from "@effect/platform-node";
import { ConsoleRpcs } from "@homelab/api/console";
import { PodLogsRpcs } from "@homelab/api/pod-logs";
import type { KubernetesError } from "@homelab/k8s/errors";
import type { Kubernetes } from "@homelab/k8s/kubernetes";
import type { VictoriaMetrics } from "@homelab/victoriametrics/victoriametrics";
import { Config, Effect, FileSystem, Layer } from "effect";
import {
  FetchHttpClient,
  HttpMiddleware,
  HttpRouter,
  HttpServerResponse,
} from "effect/http";
import type { HttpClient, HttpServerRequest } from "effect/http";
import { RpcSerialization, RpcServer } from "effect/rpc";
import type { RpcSerialization as SerializationService } from "effect/rpc/RpcSerialization";

import { actionProxy } from "./action-proxy.ts";
import { askRpc } from "./ask/ask.ts";
import { AskModelLive } from "./ask/model.ts";
import { contentTypeOf } from "./assets.ts";
import { tailnetHandshakeAuth } from "./auth/tailnet-handshake.ts";
import { timelineRpc } from "./feeds/events/timeline-rpc.ts";
import { externalSecretsRpc } from "./feeds/external-secrets.ts";
import { jobsRpc } from "./feeds/jobs/jobs-rpc.ts";
import { servicesRpc } from "./feeds/services/services-rpc.ts";
import { workloadsRpc } from "./feeds/workloads/workloads-rpc.ts";
import { KnowledgeCorpus } from "./knowledge/knowledge-corpus.ts";
import { knowledgeSearchRpcLayer } from "./knowledge/knowledge-search-server.ts";
import { KnowledgeSearchLive } from "./knowledge/knowledge-search.ts";
import type { KnowledgeSearchService } from "./knowledge/knowledge-search.ts";
import { localDiskRpcRoute } from "./local-disk-rpc-route.ts";
import type { LocalDiskSource } from "./local-disk-source.ts";
import { LocalDiskCollectorSource } from "./local-disk-source.ts";
import { logSearchRpcLayer } from "./logs/log-search-rpc.ts";
import { LogSearchLive } from "./logs/log-search.ts";
import type { LogSearchService } from "./logs/log-search.ts";
import { MachinesRpcHandlers } from "./machines-rpc.ts";
import { MachinesState } from "./machines-state.ts";
import { modelsLive, modelsRpcLayer } from "./models-rpc.ts";
import { namespacesRpc } from "./namespaces-rpc.ts";
import { photosCapacityRoute } from "./photos-capacity.ts";
import { PodLogsRpcHandlers } from "./pod-logs-rpc.ts";
import { StorageRpcHandlers } from "./storage-rpc.ts";

const port = Config.Number("CONSOLE_PORT").pipe(Config.withDefault(8788));

// Serve built assets and route misses through the client index.
const staticRoutes = Layer.unwrap(
  Effect.map(
    Config.String("CONSOLE_WEB_DIST").pipe(Config.withDefault("web/dist")),
    (root) =>
      HttpRouter.use(
        Effect.fnUntraced(function* (router) {
          const serve = (request: HttpServerRequest.HttpServerRequest) =>
            Effect.gen(function* () {
              const fs = yield* FileSystem.FileSystem;
              const requested = new URL(request.url, "http://fixture").pathname;
              // Normalize inside the dist root: a request can never
              // climb out of the asset directory it is served from.
              const within = nodePath.posix
                .normalize(requested)
                .replace(/^\.\./u, "");
              const file = nodePath.posix.join(root, within);
              // Files answer as themselves; directories and misses
              // fall back to the index so client routes resolve, and a
              // read failure of even the index is an honest 404.
              const stats = yield* Effect.orElseSucceed(
                fs.stat(file),
                () => null
              );
              const asset = requested.startsWith("/assets/");
              if (asset && stats?.type !== "File") {
                return HttpServerResponse.text("Asset not found", {
                  status: 404,
                });
              }
              const asFile =
                stats !== null && stats.type === "File"
                  ? file
                  : nodePath.posix.join(root, "index.html");
              const body = yield* Effect.orElseSucceed(
                fs.readFile(asFile),
                () => null
              );
              if (body === null) {
                return HttpServerResponse.text("not found").pipe(
                  HttpServerResponse.setStatus(404)
                );
              }
              return HttpServerResponse.uint8Array(body, {
                contentType: contentTypeOf(asFile),
                headers: {
                  "cache-control": asset
                    ? "public, max-age=31536000, immutable"
                    : "no-cache",
                },
              });
            });
          const compress = HttpMiddleware.compression({ algorithms: ["gzip"] });
          yield* router.add("GET", "/*", (request) => compress(serve(request)));
        })
      ).pipe(HttpRouter.provideRequest(NodeHttpServer.layerHttpServices))
  )
);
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
    // The request marker is route-specific, so provide exactly MachinesState.
  ).pipe(HttpRouter.provideRequest(fold));

// Close dependencies before serve; route markers require the visible output union.
const consoleLayer = (
  fold: Layer.Layer<MachinesState, Config.ConfigError | KubernetesError>,
  localDiskSource: LocalDiskSource,
  dependencies: Layer.Layer<
    MachinesState | SerializationService | VictoriaMetrics,
    Config.ConfigError | KubernetesError
  >,
  services: Layer.Layer<
    never,
    Config.ConfigError | KubernetesError,
    HttpRouter.HttpRouter
  >,
  knowledgeSearch: Layer.Layer<KnowledgeSearchService, Config.ConfigError>,
  logSearch: Layer.Layer<LogSearchService, Config.ConfigError>,
  askModel: typeof AskModelLive,
  corpus: Layer.Layer<KnowledgeCorpus, Config.ConfigError>,
  actionRoutes: Layer.Layer<never, Config.ConfigError, HttpRouter.HttpRouter>,
  inference: typeof modelsLive
) =>
  Layer.mergeAll(
    healthRoutes(fold),
    actionRoutes,
    photosCapacityRoute,
    staticRoutes,
    tailnetHandshakeAuth,
    services,
    RpcServer.layerHttp({
      group: ConsoleRpcs,
      path: "/rpc",
      protocol: "websocket",
    }).pipe(
      Layer.provide(Layer.mergeAll(MachinesRpcHandlers, StorageRpcHandlers)),
      Layer.provide(dependencies)
    ),
    localDiskRpcRoute(localDiskSource, dependencies),
    RpcServer.layerHttp({
      group: PodLogsRpcs,
      path: "/rpc/pod-logs",
      protocol: "websocket",
    }).pipe(Layer.provide(PodLogsRpcHandlers), Layer.provide(dependencies)),
    knowledgeSearchRpcLayer(knowledgeSearch, corpus),
    logSearchRpcLayer(logSearch),
    askRpc(Layer.mergeAll(fold, knowledgeSearch, logSearch, askModel)),
    modelsRpcLayer(inference)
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
  >,
  localDiskSource: LocalDiskSource = LocalDiskCollectorSource,
  knowledgeSearch: Layer.Layer<
    KnowledgeSearchService,
    Config.ConfigError
  > = KnowledgeSearchLive,
  logSearch: Layer.Layer<LogSearchService, Config.ConfigError> = LogSearchLive,
  askModel = AskModelLive,
  corpus: Layer.Layer<
    KnowledgeCorpus,
    Config.ConfigError
  > = KnowledgeCorpus.layer,
  actionRoutes: Layer.Layer<
    never,
    Config.ConfigError,
    HttpRouter.HttpRouter
  > = actionProxy,
  inference = modelsLive
) =>
  Layer.unwrap(
    Effect.map(port, (listenPort) => {
      const fold = foldDependencies(kubernetes, metrics);
      return Layer.provide(
        HttpRouter.serve(
          consoleLayer(
            fold,
            localDiskSource,
            stateDependencies(fold, metrics),
            Layer.mergeAll(
              servicesRpc(kubernetes),
              externalSecretsRpc(kubernetes),
              workloadsRpc(kubernetes),
              jobsRpc(kubernetes),
              timelineRpc(kubernetes),
              namespacesRpc(kubernetes)
            ),
            knowledgeSearch,
            logSearch,
            askModel,
            corpus,
            actionRoutes,
            inference
          )
        ),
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
