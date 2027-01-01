import {
  OverviewEvidence,
  OverviewEvidenceRpcs,
} from "@homelab/api/overview-evidence";
import type { OverviewDataset } from "@homelab/api/overview-evidence";
import { expiredCoverage } from "@homelab/domain/personal-coverage";
import {
  Config,
  Context,
  DateTime,
  Effect,
  FileSystem,
  Layer,
  Option,
  Ref,
  Schema,
} from "effect";
import { RpcServer } from "effect/rpc";

import { isPersonalOverview } from "./personal-evidence.ts";
import { personalEvidenceOnly } from "./personal-scope.ts";

const GIB = 1024 ** 3;
export const overviewFreshnessMs = 2 * 60 * 1000;
const sources = [
  { id: "connectivity", label: "Connectivity and placement" },
  { id: "work-t3", label: "Work T3 capacity" },
  { id: "backups", label: "Backup and restore" },
  { id: "deploy", label: "Deployment" },
];
const datasets: readonly Pick<OverviewDataset, "id" | "label" | "scope">[] = [
  { id: "nas", label: "NAS", scope: "NAS files" },
  { id: "photos", label: "Photos", scope: "Photo library" },
  { id: "postgres", label: "Postgres", scope: "Database backups" },
  { id: "work-t3", label: "Work T3", scope: "Workspace and application state" },
  { id: "executor", label: "Executor", scope: "Executor state" },
];

export const emptyOverviewEvidence = (
  generatedAt: string
): OverviewEvidence => ({
  connectivity: { nodeConditions: [], placementRisks: [], routes: [] },
  datasets: datasets.map((dataset) => ({
    ...dataset,
    backup: { lastCompletedAt: null, note: null, state: "unavailable" },
    cadenceHours: null,
    restore: { lastVerifiedAt: null, note: null, state: "unavailable" },
  })),
  deploy: {
    deferredWorkloads: [],
    deployedRevision: null,
    detailsHref: null,
    lastPassAt: null,
    lastPassOutcome: "unknown",
    latestGreenMainRevision: null,
    manualChanges: [],
    nextStep: null,
    observedAt: null,
    state: "unavailable",
  },
  provenance: {
    generatedAt,
    sources: sources.map((source) => ({
      ...source,
      observedAt: null,
      status: "unavailable",
    })),
  },
  workT3Capacity: {
    buildStartFloorBytes: 25 * GIB,
    colocatedPvcClaims: [],
    ephemeralLimitBytes: null,
    ephemeralUsedBytes: null,
    lastEvictionCause: null,
    observedAt: null,
    serverThresholdBytes: 22 * GIB,
    sharedSsdAvailableBytes: null,
    state: "unavailable",
  },
});

export class OverviewEvidenceSource extends Context.Service<
  OverviewEvidenceSource,
  { readonly read: Effect.Effect<OverviewEvidence> }
>()("console/OverviewEvidenceSource") {}

const decodeEvidence = Schema.decodeUnknownEffect(
  Schema.fromJsonString(OverviewEvidence)
);

// A tagged payload is decoded again so that no unknown field rides along.
const decodeExactEvidence = Schema.decodeUnknownEffect(
  Schema.fromJsonString(OverviewEvidence),
  { onExcessProperty: "error" }
);

const isFresh = (at: string | null, now: DateTime.Utc) =>
  at !== null &&
  Option.exists(DateTime.make(at), (observed) => {
    const age = DateTime.toEpochMillis(now) - DateTime.toEpochMillis(observed);
    return age >= 0 && age <= overviewFreshnessMs;
  });

export const refreshProvenance = (
  snapshot: OverviewEvidence,
  now: DateTime.Utc
): OverviewEvidence => ({
  ...snapshot,
  ...(snapshot.coverage &&
    !isFresh(snapshot.coverage.observedAt, now) && {
      coverage: expiredCoverage(snapshot.coverage),
    }),
  provenance: {
    generatedAt: DateTime.formatIso(now),
    sources: snapshot.provenance.sources.map((source) =>
      source.status === "live" && !isFresh(source.observedAt, now)
        ? { ...source, status: "stale" }
        : source
    ),
  },
  workT3Capacity:
    snapshot.workT3Capacity.state === "available" &&
    !isFresh(snapshot.workT3Capacity.observedAt, now)
      ? {
          ...snapshot.workT3Capacity,
          sharedSsdAvailableBytes: null,
          state: "partial",
        }
      : snapshot.workT3Capacity,
});

const failedRead = (
  snapshot: OverviewEvidence,
  generatedAt: string,
  state: "denied" | "unavailable"
): OverviewEvidence => ({
  ...snapshot,
  ...(snapshot.coverage && { coverage: expiredCoverage(snapshot.coverage) }),
  deploy: { ...snapshot.deploy, state },
  provenance: {
    generatedAt,
    sources: snapshot.provenance.sources.map((source) => ({
      ...source,
      status:
        state === "unavailable" && source.observedAt !== null ? "stale" : state,
    })),
  },
  workT3Capacity: {
    ...snapshot.workT3Capacity,
    sharedSsdAvailableBytes: null,
    state,
  },
});

export const OverviewEvidenceLive = Layer.effect(
  OverviewEvidenceSource,
  Effect.gen(function* () {
    const path = yield* Config.option(
      Config.String("CONSOLE_OVERVIEW_EVIDENCE_PATH")
    ).pipe(Effect.orElseSucceed(() => Option.none()));
    const personalOnly = yield* personalEvidenceOnly;
    const fs = yield* FileSystem.FileSystem;
    const lastGood = yield* Ref.make<OverviewEvidence | null>(null);
    return {
      read: Effect.gen(function* () {
        const now = yield* DateTime.now;
        const generatedAt = DateTime.formatIso(now);
        if (Option.isNone(path)) {
          return emptyOverviewEvidence(generatedAt);
        }
        const unscoped = { _tag: "UnscopedEvidence" } as const;
        return yield* fs.readFileString(path.value).pipe(
          Effect.flatMap((contents) =>
            Effect.flatMap(decodeEvidence(contents), (snapshot) => {
              if (!snapshot.coverage) {
                return personalOnly
                  ? Effect.fail(unscoped)
                  : Effect.succeed(snapshot);
              }
              return Effect.filterOrFail(
                decodeExactEvidence(contents),
                (exact) =>
                  isPersonalOverview(
                    exact,
                    emptyOverviewEvidence(generatedAt),
                    DateTime.toEpochMillis(now)
                  ),
                () => unscoped
              );
            })
          ),
          Effect.tap((snapshot) => Ref.set(lastGood, snapshot)),
          Effect.map((snapshot) => refreshProvenance(snapshot, now)),
          Effect.catch((error) =>
            Effect.map(Ref.get(lastGood), (snapshot) =>
              failedRead(
                snapshot ?? emptyOverviewEvidence(generatedAt),
                generatedAt,
                error._tag === "PlatformError" &&
                  error.reason._tag === "PermissionDenied"
                  ? "denied"
                  : "unavailable"
              )
            )
          )
        );
      }),
    };
  })
);

export const overviewEvidenceRpc = (
  source: Layer.Layer<OverviewEvidenceSource, never, FileSystem.FileSystem>
) =>
  RpcServer.layerHttp({
    group: OverviewEvidenceRpcs,
    path: "/rpc/overview-evidence",
    protocol: "websocket",
  }).pipe(
    Layer.provide(
      OverviewEvidenceRpcs.toLayer(
        OverviewEvidenceSource.use(({ read }) =>
          Effect.succeed({
            GetOverviewEvidence: () =>
              Effect.map(read, (snapshot) => ({
                ...snapshot,
                datasets: snapshot.datasets.filter(({ id }) => id !== "photos"),
              })),
          })
        )
      )
    ),
    Layer.provide(source)
  );
