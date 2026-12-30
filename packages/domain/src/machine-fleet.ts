import { DateTime, Option, Result, Schema } from "effect";

import { expired, publicationExpired } from "./machine-fleet-expiry.ts";
import type { Machine } from "./machine.ts";
import { expire, hostless, PersonalCoverage } from "./personal-coverage.ts";

const macAddress =
  /(?:\b[\da-f]{2}(?:[:-][\da-f]{2}){5}\b|\b[\da-f]{4}(?:\.[\da-f]{4}){2}\b)/iu;
const address =
  /(?:\b\d{1,3}(?:\.\d{1,3}){3}\b|::|\b[\da-f]{1,4}(?::[\da-f]{1,4}){2,}\b)/iu;
const privateText =
  /(?:https?:\/\/|\\|\/(?:home|var|mnt|etc)(?:\/|\b)|\bbearer\s+|\b(?:token|password)\s*=)/iu;
const safeText = (text: string) =>
  !macAddress.test(text) && !address.test(text) && !privateText.test(text);

const PublicText = Schema.String.check(
  Schema.makeFilter(
    (text) => safeText(text) && !/(?:^|[\s("'=:])\//u.test(text)
  )
);
const TargetHref = Schema.String.check(
  Schema.makeFilter((href) => {
    const decoded = Result.try(() => decodeURIComponent(href));
    return (
      Result.isSuccess(decoded) &&
      /^\/(?![/\\])/u.test(decoded.success) &&
      href.startsWith("/") &&
      !/[\s%\p{Cc}]/u.test(decoded.success) &&
      safeText(decoded.success)
    );
  })
);
const Timestamp = Schema.String.check(
  Schema.isPattern(
    /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/u
  ),
  Schema.makeFilter((value) => {
    const day = value.slice(0, 10);
    const midnight = DateTime.make(`${day}T00:00:00Z`);
    return (
      Option.isSome(DateTime.make(value)) &&
      Option.isSome(midnight) &&
      DateTime.formatIsoDateUtc(midnight.value) === day
    );
  })
);
const Unknown = Schema.Literal("unknown");
const KnownNumber = Schema.Union([
  Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
  Unknown,
]);
const KnownBoolean = Schema.Union([Schema.Boolean, Unknown]);
const StorageBucket = Schema.Struct({
  capacityBytes: KnownNumber,
  freeBytes: KnownNumber,
  usedBytes: KnownNumber,
});
const ImpactItem = Schema.Struct({
  kind: Schema.Literals(["workload", "route", "storage", "service", "unknown"]),
  name: PublicText,
  reason: PublicText,
  targetHref: Schema.optional(TargetHref),
});
const OfflineImpact = Schema.Struct({
  assessedAt: Timestamp,
  capacityBlockers: Schema.Array(ImpactItem),
  confirmedSurvivors: Schema.Array(ImpactItem),
  dependentRoutes: Schema.Array(ImpactItem),
  maintenanceBlockers: Schema.Array(
    Schema.Struct({
      code: PublicText,
      observedAt: Timestamp,
      summary: PublicText,
    })
  ),
  quorumImpact: Schema.Struct({
    status: Schema.Literals([
      "safe",
      "single-server-risk",
      "quorum-loss",
      "unknown",
    ]),
    summary: PublicText,
    votingServersRemaining: KnownNumber,
    votingServersTotal: KnownNumber,
  }),
  sameHostReplicas: Schema.Array(
    Schema.Struct({
      detail: PublicText,
      replicaCount: Schema.Natural,
      workload: PublicText,
    })
  ),
  singleHostOrPinnedOutages: Schema.Array(ImpactItem),
  unknowns: Schema.Array(ImpactItem),
});

const MachineFleetHost = Schema.Struct({
  actualRole: Schema.Literals([
    "control-plane-server",
    "worker",
    "unregistered",
    "unknown",
  ]),
  availability: Schema.Literals(["always-on", "opportunistic", "unknown"]),
  compute: Schema.Struct({
    allocatableCpuCores: KnownNumber,
    allocatableMemoryBytes: KnownNumber,
    gpu: Schema.Struct({
      allocatableDevices: KnownNumber,
      availableVramBytes: KnownNumber,
      installed: KnownBoolean,
      model: Schema.NullOr(PublicText),
    }),
    requestedCpuCores: KnownNumber,
    requestedMemoryBytes: KnownNumber,
  }),
  declaredRole: Schema.Literals(["control-plane-server", "worker", "unknown"]),
  draining: KnownBoolean,
  enrollment: Schema.Literals([
    "enrolled",
    "pending",
    "disabled",
    "unregistered",
  ]),
  id: PublicText.check(
    Schema.isPattern(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u),
    Schema.isMaxLength(63)
  ),
  lastSeenAt: Schema.NullOr(Timestamp),
  modelEligibility: Schema.Struct({
    reason: Schema.optional(PublicText),
    status: Schema.Literals(["verified", "ineligible", "unknown"]),
  }),
  offlineImpact: OfflineImpact,
  storage: Schema.Struct({
    physicalVolumes: StorageBucket,
    pvcs: StorageBucket,
    scratch: StorageBucket,
    system: StorageBucket,
  }),
});
export type MachineFleetHost = typeof MachineFleetHost.Type;

export const MachineFleetSnapshot = Schema.Struct({
  coverage: Schema.optionalKey(PersonalCoverage),
  generatedAt: Timestamp,
  hosts: Schema.Array(MachineFleetHost),
  maxAgeSeconds: Schema.Finite.check(Schema.isGreaterThan(0)),
  schemaVersion: Schema.Literal("1"),
}).check(
  Schema.makeFilter(
    ({ hosts }) => new Set(hosts.map(({ id }) => id)).size === hosts.length
  ),
  hostless
);
export type MachineFleetSnapshot = typeof MachineFleetSnapshot.Type;

const decodeSnapshot = Schema.decodeUnknownResult(MachineFleetSnapshot, {
  onExcessProperty: "error",
});

const withoutExpiredSurvivors = (
  host: MachineFleetHost,
  maxAgeSeconds: number,
  nowMs: number
): MachineFleetHost => {
  const { offlineImpact } = host;
  if (!expired(offlineImpact.assessedAt, maxAgeSeconds, nowMs)) {
    return host;
  }
  return {
    ...host,
    offlineImpact: {
      ...offlineImpact,
      confirmedSurvivors: [],
      unknowns: [
        ...offlineImpact.unknowns,
        {
          kind: "unknown",
          name: "Stale offline assessment",
          reason:
            "The assessment timestamp is older than the published age limit. Previously reported survivors are not confirmed.",
        },
      ],
    },
  };
};

export const evaluateFleetSnapshot = (
  raw: unknown,
  nowMs: number,
  maxAgeLimitSeconds = Number.POSITIVE_INFINITY
):
  | { status: "malformed"; snapshot: null }
  | { status: "ok" | "stale"; snapshot: MachineFleetSnapshot } => {
  const result = decodeSnapshot(raw);
  if (Result.isFailure(result)) {
    return { snapshot: null, status: "malformed" };
  }
  const snapshot = result.success;
  const { hosts } = snapshot;
  const maxAgeSeconds = Math.min(snapshot.maxAgeSeconds, maxAgeLimitSeconds);
  if (publicationExpired(snapshot, maxAgeSeconds, nowMs)) {
    return { snapshot: expire(snapshot), status: "stale" };
  }
  return {
    snapshot: {
      ...snapshot,
      hosts: hosts.map((host) =>
        withoutExpiredSurvivors(host, maxAgeSeconds, nowMs)
      ),
    },
    status: "ok",
  };
};

type OfflineImpact = typeof OfflineImpact.Type;
type LiveMachine = Pick<Machine, "name" | "ready">;

const compoundQuorum = (
  published: OfflineImpact["quorumImpact"]
): OfflineImpact["quorumImpact"] => {
  const knownRisk =
    published.status === "quorum-loss" ||
    published.status === "single-server-risk";
  return {
    ...published,
    status: knownRisk ? published.status : "unknown",
    summary: knownRisk
      ? `Published assessment: ${published.summary} Quorum for current conditions has not been verified.`
      : "Quorum for current conditions has not been verified.",
    votingServersRemaining: "unknown",
  };
};

export const simulateOfflineImpact = (
  host: MachineFleetHost,
  allHosts: readonly MachineFleetHost[],
  liveMachines: readonly LiveMachine[] | null
): OfflineImpact => {
  const published = host.offlineImpact;
  const catalog = new Set(allHosts.map(({ id }) => id));
  const unrecognized =
    liveMachines?.filter(({ name }) => !catalog.has(name)) ?? [];
  const ready = new Set(
    liveMachines?.filter((machine) => machine.ready).map(({ name }) => name)
  );
  const unavailable =
    liveMachines === null
      ? []
      : allHosts.filter(
          (other) =>
            other.id !== host.id &&
            other.enrollment === "enrolled" &&
            other.actualRole !== "unregistered" &&
            !ready.has(other.id)
        );
  const compound =
    unavailable.length > 0 ||
    liveMachines?.some(
      ({ name, ready: isReady }) => name !== host.id && !isReady
    );
  const unknowns = [...published.unknowns];
  if (unrecognized.length > 0) {
    unknowns.push({
      kind: "unknown",
      name: "Unrecognized live machines",
      reason:
        "Placement and usable capacity are not verified for machines outside the inventory.",
    });
  }
  if (!compound && liveMachines !== null) {
    return { ...published, unknowns };
  }
  unknowns.push({
    kind: "service",
    name: compound ? "Combined-loss capacity" : "Live readiness",
    reason: compound
      ? "Another machine is unavailable or not ready. The published single-host assessment does not verify this combined loss."
      : "Live readiness is unavailable. The published assessment cannot be checked against current conditions.",
  });
  return {
    ...published,
    confirmedSurvivors: [],
    quorumImpact: compoundQuorum(published.quorumImpact),
    unknowns: [
      ...unknowns,
      ...published.confirmedSurvivors.map((item) => ({
        ...item,
        reason: "Survival was reported for the published assessment only.",
      })),
    ],
  };
};
