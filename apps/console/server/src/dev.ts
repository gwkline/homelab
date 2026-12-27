// The dev/fixture entry: the deterministic Kubernetes and metrics
// boundaries, so the UI, its screenshots, and its tests run without a
// cluster. Pretty logs, because a person is reading them.
import { fileURLToPath } from "node:url";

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
import { Clock, Layer } from "effect";

import { actionFixtureRoute } from "./action-fixture.ts";
import { AskModelFixture } from "./ask/model.ts";
import { pinnedClock } from "./dev-clock.ts";
import { KnowledgeCorpusFixture } from "./knowledge/knowledge-corpus-fixture.ts";
import { KnowledgeSearchFixture } from "./knowledge/knowledge-search-fixture.ts";
import { LocalDiskFixtureSource } from "./local-disk-fixture.ts";
import { LogSearchFixture } from "./logs/log-search-fixture.ts";
import { modelsFixture } from "./models-fixture.ts";
import { OverviewEvidenceFixture } from "./overview-evidence-fixture.ts";
import { fixtureImmich } from "./photos/immich-fixture.ts";
import { consoleServer } from "./server.ts";
import { TrainingSourceLive } from "./training-live.ts";

const { env: fixtureEnvironment } = process;

// slop: the dev entry defaults the local publisher to a checked-in synthetic file.
fixtureEnvironment.CONSOLE_FLEET_SNAPSHOT_PATH ??= fileURLToPath(
  new URL("../../fixtures/fleet-snapshot.json", import.meta.url)
);

// The screenshot archive pins this entry's clock through
// CONSOLE_SHOTS_NOW; nothing else sets it, and the pin is the
// archive's, not the app's.
// slop: the dev entry's own environment, not app configuration
const shotsNow = process.env.CONSOLE_SHOTS_NOW;
const clockLayer =
  shotsNow === undefined
    ? undefined
    : Layer.succeed(Clock.Clock, pinnedClock(shotsNow));

// slop: the dev entry reads this isolated browser-test fixture mode, not app configuration
const fixturePodsDenied = process.env.CONSOLE_FIXTURE_PODS_DENIED === "true";
// slop: the dev entry reads this isolated browser-test fixture mode, not app configuration
const fixtureEventsDenied =
  fixtureEnvironment.CONSOLE_FIXTURE_EVENTS_DENIED === "true";
const fixtureLogsDenied =
  // slop: the fixture entry's own isolated authorization test switch
  fixtureEnvironment.CONSOLE_FIXTURE_LOGS_DENIED === "true";
// slop: the dev entry reads this isolated browser-test fixture mode, not app configuration
const fixtureNamespacesDenied =
  // slop: local fixture selector for the independent namespace permission test.
  process.env.CONSOLE_FIXTURE_NAMESPACES_DENIED === "true";
// slop: fixture selector for the independent namespace permission test.
const fixtureServicesDenied =
  // slop: this fixture selector is test-only configuration.
  process.env.CONSOLE_FIXTURE_SERVICES_DENIED === "true";
const fixtureIngressesDenied =
  // slop: this isolated fixture switch covers only the existing Ingress watch.
  fixtureEnvironment.CONSOLE_FIXTURE_INGRESSES_DENIED === "true";
// slop: fixture selector for independently denied batch APIs.
const fixtureJobsDenied =
  fixtureEnvironment.CONSOLE_FIXTURE_JOBS_DENIED === "true";
const fixtureCronJobsDenied =
  fixtureEnvironment.CONSOLE_FIXTURE_CRONJOBS_DENIED === "true";
const knowledgeFixtureState =
  fixtureEnvironment.CONSOLE_FIXTURE_KNOWLEDGE_STATE === "denied" ||
  fixtureEnvironment.CONSOLE_FIXTURE_KNOWLEDGE_STATE === "unconfigured"
    ? fixtureEnvironment.CONSOLE_FIXTURE_KNOWLEDGE_STATE
    : "available";
let kubernetes = KubernetesFake;
if (fixturePodsDenied) {
  kubernetes = KubernetesPodsDenied;
}
if (fixtureEventsDenied) {
  kubernetes = KubernetesEventsDenied;
}
if (fixtureLogsDenied) {
  kubernetes = KubernetesLogsDenied;
}
if (fixtureNamespacesDenied) {
  kubernetes = KubernetesNamespacesDenied;
}
if (fixtureServicesDenied) {
  kubernetes = KubernetesServicesDenied;
}
if (fixtureIngressesDenied) {
  kubernetes = KubernetesIngressesDenied;
}
if (fixtureJobsDenied) {
  kubernetes = KubernetesJobsDenied;
}
if (fixtureCronJobsDenied) {
  kubernetes = KubernetesCronJobsDenied;
}
// slop: dev fixture state is selected only by the local browser test harness
const storageState = process.env.CONSOLE_FIXTURE_STORAGE_STATE;
const storageFixture = (
  state: string | undefined
): typeof VictoriaMetricsFake => {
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
const metrics = storageFixture(storageState);
// slop: local browser fixture injection is read only by the dev entry.
const localDiskFixture =
  fixtureEnvironment.CONSOLE_FIXTURE_LOCAL_DISK === "true"
    ? LocalDiskFixtureSource
    : undefined;

const audit: AuditEntry[] = [];
const server = consoleServer(
  kubernetes,
  metrics,
  OverviewEvidenceFixture,
  localDiskFixture,
  KnowledgeSearchFixture(knowledgeFixtureState),
  LogSearchFixture,
  AskModelFixture,
  KnowledgeCorpusFixture(knowledgeFixtureState, audit),
  actionFixtureRoute(audit),
  // slop: the dev entry selects the local fixture availability.
  Layer.merge(
    modelsFixture(
      fixtureEnvironment.CONSOLE_FIXTURE_MODELS_OFFLINE === "true",
      audit
    ),
    fixtureEnvironment.CONSOLE_TRAINING_ENABLED === "true"
      ? TrainingSourceLive
      : Layer.empty
  ),
  fixtureImmich()
).pipe(
  clockLayer === undefined
    ? (self) => self
    : (self) => Layer.provide(self, clockLayer)
);

NodeRuntime.runMain(Layer.launch(server));
