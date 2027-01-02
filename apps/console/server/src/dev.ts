// The dev/fixture entry: the deterministic Kubernetes and metrics
// boundaries, so the UI, its screenshots, and its tests run without a
// cluster. Pretty logs, because a person is reading them.
import { NodeRuntime } from "@effect/platform-node";
import type { AuditEntry } from "@homelab/api/actions";
import {
  KubernetesFake,
  KubernetesPodsDenied,
  KubernetesEventsDenied,
  KubernetesLogsDenied,
  KubernetesNamespacesDenied,
  KubernetesServicesDenied,
  KubernetesIngressesDenied,
  KubernetesJobsDenied,
  KubernetesCronJobsDenied,
} from "@homelab/k8s/fake";
import {
  VictoriaMetricsFake,
  VictoriaMetricsFakeStorageState,
  VictoriaMetricsDown,
} from "@homelab/victoriametrics/fake";
import { Clock, Effect, Layer, Option } from "effect";

import { actionFixtureRoute } from "./action-fixture.ts";
import { AskModelFixture } from "./ask/model.ts";
import { pinnedClock } from "./dev-clock.ts";
import { devFixtureConfig, devFleetDefaults } from "./dev-config.ts";
import { makeAgentFixture } from "./hermes-agent-fixture.ts";
import { hermesAgentRoutes } from "./hermes-agent-route.ts";
import { KnowledgeCorpusFixture } from "./knowledge/knowledge-corpus-fixture.ts";
import { KnowledgeSearchFixture } from "./knowledge/knowledge-search-fixture.ts";
import { LocalDiskFixtureSource } from "./local-disk-fixture.ts";
import { LogSearchFixture } from "./logs/log-search-fixture.ts";
import { modelsFixture } from "./models-fixture.ts";
import { OverviewEvidenceFixture } from "./overview-evidence-fixture.ts";
import { fixtureImmich } from "./photos/immich-fixture.ts";
import { ReachabilityStoreFixture } from "./reachability-fixture.ts";
import { consoleServer } from "./server.ts";
import { TrainingSourceLive } from "./training-live.ts";

const storageFixture = (state: string): typeof VictoriaMetricsFake => {
  if (state === "unavailable") {
    return VictoriaMetricsDown;
  }
  if (
    state === "denied" ||
    state === "empty" ||
    state === "failed" ||
    state === "partial"
  ) {
    return VictoriaMetricsFakeStorageState(state);
  }
  return VictoriaMetricsFake;
};

const server = Layer.unwrap(
  Effect.gen(function* () {
    const config = yield* devFixtureConfig;
    const denied = [
      [config.cronJobsDenied, KubernetesCronJobsDenied],
      [config.jobsDenied, KubernetesJobsDenied],
      [config.ingressesDenied, KubernetesIngressesDenied],
      [config.servicesDenied, KubernetesServicesDenied],
      [config.namespacesDenied, KubernetesNamespacesDenied],
      [config.logsDenied, KubernetesLogsDenied],
      [config.eventsDenied, KubernetesEventsDenied],
      [config.podsDenied, KubernetesPodsDenied],
    ] as const;
    const kubernetes =
      denied.find(([selected]) => selected)?.[1] ?? KubernetesFake;
    const audit: AuditEntry[] = [];
    const fixture = consoleServer(
      kubernetes,
      storageFixture(config.storageState),
      OverviewEvidenceFixture,
      config.localDisk ? LocalDiskFixtureSource : undefined,
      KnowledgeSearchFixture(config.knowledgeState),
      LogSearchFixture,
      AskModelFixture,
      KnowledgeCorpusFixture(config.knowledgeState, audit),
      actionFixtureRoute(audit),
      Layer.merge(
        modelsFixture(config.modelsOffline, audit),
        config.trainingEnabled ? TrainingSourceLive : Layer.empty
      ),
      fixtureImmich(),
      ReachabilityStoreFixture,
      hermesAgentRoutes(makeAgentFixture())
    ).pipe(Layer.provide(devFleetDefaults()));
    if (Option.isNone(config.shotsNow)) {
      return fixture;
    }
    const clock = yield* Clock.Clock;
    return fixture.pipe(
      Layer.provide(
        Layer.succeed(Clock.Clock, pinnedClock(config.shotsNow.value, clock))
      )
    );
  })
);

NodeRuntime.runMain(Layer.launch(server));
