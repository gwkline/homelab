// The production entry: the live Kubernetes and VictoriaMetrics
// boundaries, JSON logs for whatever scrapes them, and NodeRuntime's
// signal handling — SIGTERM interrupts the launch fiber, the scope
// closes, and the HTTP layer ends its connections gracefully.
import { NodeFileSystem, NodeRuntime } from "@effect/platform-node";
import { KubernetesLive } from "@homelab/k8s/live";
import { TelemetryLive } from "@homelab/telemetry/telemetry";
import { VictoriaMetricsLive } from "@homelab/victoriametrics/live";
import { Config, Effect, Layer, Logger } from "effect";

import { actionExecutor } from "./action-server.ts";
import { publishFromKubernetes } from "./fleet-publication.ts";
import { runOverviewEvidencePublisher } from "./overview-evidence-publisher.ts";
import { OverviewEvidenceLive } from "./overview-evidence-rpc.ts";
import { consoleServer } from "./server.ts";
import { runWolSender } from "./wol-sender.ts";

// The production stack: the live boundaries, the telemetry that traces
// every request through them to the cluster's collector when
// OTEL_EXPORTER_OTLP_ENDPOINT is configured, JSON logs for whatever
// scrapes them, and NodeRuntime's signal handling — SIGTERM interrupts
// the launch fiber, the scope closes, and the HTTP layer ends its
// connections gracefully.
NodeRuntime.runMain(
  Effect.gen(function* () {
    const wolSender = yield* Config.Boolean("CONSOLE_WOL_SENDER_ONLY").pipe(
      Config.withDefault(false)
    );
    if (wolSender) {
      return yield* runWolSender;
    }
    const publishOverview = yield* Config.Boolean(
      "CONSOLE_OVERVIEW_PUBLISH_ONLY"
    ).pipe(Config.withDefault(false));
    if (publishOverview) {
      return yield* runOverviewEvidencePublisher;
    }
    const publishFleet = yield* Config.Boolean(
      "CONSOLE_FLEET_PUBLISHER_ONLY"
    ).pipe(Config.withDefault(false));
    if (publishFleet) {
      return yield* publishFromKubernetes.pipe(
        Effect.provide(NodeFileSystem.layer)
      );
    }
    return yield* Layer.launch(
      Layer.provide(
        Layer.unwrap(
          Effect.map(
            Config.Boolean("CONSOLE_ACTION_EXECUTOR_ONLY").pipe(
              Config.withDefault(false)
            ),
            (executor) =>
              executor
                ? actionExecutor
                : consoleServer(
                    KubernetesLive,
                    VictoriaMetricsLive,
                    OverviewEvidenceLive
                  )
          )
        ),
        Layer.mergeAll(Logger.layer([Logger.consoleJson]), TelemetryLive)
      )
    );
  })
);
