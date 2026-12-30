import { OverviewEvidence } from "@homelab/api/overview-evidence";
import { MachineFleetSnapshot } from "@homelab/domain/machine-fleet";
import type {
  PersonalCoverage,
  PersonalWorkload,
} from "@homelab/domain/personal-coverage";
import { Clock, Config, Effect, Option, Schema } from "effect";

import {
  liveEvidenceInputs,
  publishConfigMap,
} from "./overview-evidence-inputs.ts";
import type { InputFailure } from "./overview-evidence-inputs.ts";
import { emptyOverviewEvidence } from "./overview-evidence-rpc.ts";
import { iso } from "./overview-evidence-time.ts";
import { collectPersonalBackups } from "./personal-backups.ts";
import type { Reader } from "./personal-backups.ts";
import { personalMaxAgeSeconds, personalWorkloads } from "./personal-scope.ts";

const workloadStatus = Schema.Struct({
  metadata: Schema.Struct({ generation: Schema.optionalKey(Schema.Int) }),
  spec: Schema.Struct({ replicas: Schema.optionalKey(Schema.Natural) }),
  status: Schema.optionalKey(
    Schema.Struct({
      observedGeneration: Schema.optionalKey(Schema.Int),
      readyReplicas: Schema.optionalKey(Schema.Natural),
    })
  ),
});

const readWorkload = (
  input: Reader,
  workload: (typeof personalWorkloads)[number],
  now: number
) => {
  const { name, namespace, resource } = workload;
  const unknown: PersonalWorkload = {
    desired: null,
    name,
    namespace,
    observedAt: null,
    ready: null,
    state: "unknown",
  };
  return input
    .get(
      `/apis/apps/v1/namespaces/${namespace}/${resource}/${name}`,
      workloadStatus
    )
    .pipe(
      Effect.match({
        onFailure: () => unknown,
        onSuccess: ({ metadata, spec, status }): PersonalWorkload => {
          const desired = spec.replicas ?? 1;
          const ready = status?.readyReplicas ?? 0;
          const current =
            status !== undefined &&
            metadata.generation !== undefined &&
            status.observedGeneration === metadata.generation;
          if (!current) {
            return { ...unknown, desired, observedAt: iso(now) };
          }
          return {
            desired,
            name,
            namespace,
            observedAt: iso(now),
            ready,
            state: desired > 0 && ready >= desired ? "ready" : "degraded",
          };
        },
      })
    );
};

const collectCoverage = (input: Reader, now: number) =>
  Effect.map(
    Effect.forEach(
      personalWorkloads,
      (workload) => readWorkload(input, workload, now),
      { concurrency: "unbounded" }
    ),
    (workloads): PersonalCoverage => ({
      observedAt: iso(now),
      scope: "personal",
      workloads,
    })
  );

const sourceStatus = (failures: readonly InputFailure[]) => {
  if (failures.includes("denied")) {
    return "denied";
  }
  return failures.length > 0 ? "unavailable" : "live";
};

export const collectPersonalOverview = (input: Reader) =>
  Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const [backups, coverage] = yield* Effect.all(
      [collectPersonalBackups(input, now), collectCoverage(input, now)],
      { concurrency: 2 }
    );
    const base = emptyOverviewEvidence(iso(now));
    const status = sourceStatus(backups.flatMap(({ failures }) => failures));
    return {
      ...base,
      coverage,
      datasets: backups.map(({ dataset }) => dataset),
      provenance: {
        generatedAt: iso(now),
        sources: base.provenance.sources.map((source) =>
          source.id === "backups"
            ? {
                ...source,
                observedAt: status === "live" ? iso(now) : null,
                status,
              }
            : source
        ),
      },
    } satisfies OverviewEvidence;
  });

export const collectPersonalFleet = (input: Reader) =>
  Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    return {
      coverage: yield* collectCoverage(input, now),
      generatedAt: iso(now),
      hosts: [],
      maxAgeSeconds: personalMaxAgeSeconds,
      schemaVersion: "1",
    } satisfies MachineFleetSnapshot;
  });

const encodeOverview = Schema.encodeEffect(
  Schema.fromJsonString(OverviewEvidence)
);
const encodeFleet = Schema.encodeEffect(
  Schema.fromJsonString(MachineFleetSnapshot)
);

type Publisher = "fleet" | "overview";

const publishPersonal = (
  publisher: Publisher,
  input: Reader,
  write: typeof publishConfigMap
) =>
  publisher === "overview"
    ? collectPersonalOverview(input).pipe(
        Effect.flatMap(encodeOverview),
        Effect.flatMap((payload) =>
          write("console-overview-evidence", "overview-evidence.json", payload)
        )
      )
    : collectPersonalFleet(input).pipe(
        Effect.flatMap(encodeFleet),
        Effect.flatMap((payload) =>
          write("console-fleet-snapshot", "fleet-snapshot.json", payload)
        )
      );

export const runPersonalPublisher = (
  publisher: Publisher,
  input: Reader = liveEvidenceInputs,
  write: typeof publishConfigMap = publishConfigMap
) =>
  Effect.gen(function* () {
    const scope = yield* Config.option(Config.String("CONSOLE_PUBLISH_SCOPE"));
    if (Option.getOrNull(scope) !== "personal") {
      return yield* Effect.logWarning(
        "Nothing collected: CONSOLE_PUBLISH_SCOPE is not set to personal."
      );
    }
    yield* publishPersonal(publisher, input, write).pipe(
      Effect.mapError(() => "Cannot publish personal evidence")
    );
  });
