import { createServer } from "node:http";

import { NodeFileSystem, NodeHttpServer } from "@effect/platform-node";
import { PodLogsRpcs } from "@homelab/api/pod-logs";
import type { KubernetesError } from "@homelab/k8s/errors";
import type { Kubernetes } from "@homelab/k8s/kubernetes";
import type { VictoriaMetrics } from "@homelab/victoriametrics/victoriametrics";
import { Config, Effect, Layer } from "effect";
import type { FileSystem } from "effect";
import { FetchHttpClient, HttpRouter } from "effect/http";
import type { HttpClient } from "effect/http";
import { RpcSerialization, RpcServer } from "effect/rpc";
import type { RpcSerialization as SerializationService } from "effect/rpc/RpcSerialization";

import { actionProxy } from "./action-proxy.ts";
import { AskModelLive } from "./ask/model.ts";
import { askRoutes } from "./ask/rpc.ts";
import { tailnetHandshakeAuth } from "./auth/tailnet-handshake.ts";
import { consoleRpc, uptimeRoutes } from "./console-rpc.ts";
import { executorHealthRoutes } from "./executor/route.ts";
import { timelineRpc } from "./feeds/events/timeline-rpc.ts";
import { externalSecretsRpc } from "./feeds/external-secrets.ts";
import { jobsRpc } from "./feeds/jobs/jobs-rpc.ts";
import { servicesRpc } from "./feeds/services/services-rpc.ts";
import { workloadsRpc } from "./feeds/workloads/workloads-rpc.ts";
import { healthRoutes } from "./health-routes.ts";
import { hermesAgentRoutes } from "./hermes-agent-route.ts";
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
import { MachinesState } from "./machines-state.ts";
import { modelsLive, modelsRpcLayer } from "./models-rpc.ts";
import { namespacesRpc } from "./namespaces-rpc.ts";
import {
  OverviewEvidenceLive,
  overviewEvidenceRpc,
} from "./overview-evidence-rpc.ts";
import type { OverviewEvidenceSource } from "./overview-evidence-rpc.ts";
import { personalRecordRoutes } from "./personal/record-routes.ts";
import { personalReminderInboxRoutes } from "./personal/reminder-inbox-route.ts";
import { personalTravelRoutes } from "./personal/travel-route.ts";
import { photosRoutes } from "./photos/immich-route.ts";
import { ImmichLive } from "./photos/immich-upstream.ts";
import { PodLogsRpcHandlers } from "./pod-logs-rpc.ts";
import { reachabilityLive } from "./reachability-store.ts";
import type { ReachabilityStore } from "./reachability-store.ts";
import { staticRoutes } from "./static-routes.ts";
import { toolRoutes } from "./tools-route.ts";
// oxfmt-ignore
import { personalRoutes } from "./personal/personal-route.ts";

const port = Config.Number("CONSOLE_PORT").pipe(Config.withDefault(8788));
// Layer memoization lets health routes and RPC handlers share one MachinesState.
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
// Keep the output union inferred so providing it closes the RPC requirements.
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
  actionRoutes: Layer.Layer<
    never,
    Config.ConfigError,
    Layer.Services<ReturnType<typeof hermesAgentRoutes>> | FileSystem.FileSystem
  >,
  inference: typeof modelsLive,
  immich: typeof ImmichLive,
  evidence: Layer.Layer<OverviewEvidenceSource, never, FileSystem.FileSystem>,
  reachability: Layer.Layer<ReachabilityStore, Config.ConfigError>
) =>
  Layer.mergeAll(
    healthRoutes(fold),
    actionRoutes,
    photosRoutes(immich),
    personalTravelRoutes,
    staticRoutes,
    tailnetHandshakeAuth,
    services,
    Layer.mergeAll(consoleRpc, uptimeRoutes(reachability)).pipe(
      Layer.provide(dependencies)
    ),
    overviewEvidenceRpc(evidence).pipe(
      Layer.provide(
        Layer.mergeAll(NodeFileSystem.layer, RpcSerialization.layerNdjson)
      )
    ),
    localDiskRpcRoute(localDiskSource, dependencies),
    RpcServer.layerHttp({
      group: PodLogsRpcs,
      path: "/rpc/pod-logs",
      protocol: "websocket",
    }).pipe(Layer.provide(PodLogsRpcHandlers), Layer.provide(dependencies)),
    knowledgeSearchRpcLayer(knowledgeSearch, corpus),
    logSearchRpcLayer(logSearch),
    askRoutes(
      askModel,
      Layer.mergeAll(fold, knowledgeSearch, logSearch, inference).pipe(
        Layer.provide(NodeFileSystem.layer)
      )
    ),
    toolRoutes.pipe(Layer.provide(inference)),
    personalRoutes(),
    personalRecordRoutes,
    personalReminderInboxRoutes,
    executorHealthRoutes(),
    modelsRpcLayer(inference)
  ).pipe(
    HttpRouter.provideRequest(NodeFileSystem.layer),
    Layer.provide(NodeFileSystem.layer)
  );

// On SIGTERM NodeRuntime closes the scope; the HTTP finalizer drains connections.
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
  evidence: Layer.Layer<
    OverviewEvidenceSource,
    never,
    FileSystem.FileSystem
  > = OverviewEvidenceLive,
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
    HttpRouter.HttpRouter | FileSystem.FileSystem
  > = actionProxy,
  inference = modelsLive,
  immich = ImmichLive,
  reachability = reachabilityLive(metrics),
  agentRoutes = hermesAgentRoutes()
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
            Layer.merge(actionRoutes, agentRoutes),
            inference,
            immich,
            evidence,
            reachability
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
