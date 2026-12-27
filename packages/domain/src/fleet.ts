import { DateTime, Option, Schema } from "effect";

const SchemaVersion = Schema.Literal("1");
const LogicalId = Schema.String.check(
  Schema.isPattern(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u),
  Schema.isMaxLength(63),
  Schema.makeFilter((id) => !/^[\da-f]{2}(?:-[\da-f]{2}){5}$/u.test(id))
);
const Unknown = Schema.Literal("unknown");
const KnownBoolean = Schema.Union([Schema.Boolean, Unknown]);
const KnownCount = Schema.Union([Schema.Natural, Unknown]);
const PositiveOrZero = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0));
const PrivateRef = Schema.NonEmptyString;
const HostState = Schema.Literals(["enabled", "pending", "disabled"]);
const Membership = Schema.Literals(["existing", "candidate"]);
const Availability = Schema.Literals(["always-on", "intermittent", "unknown"]);
const ApprovedRole = Schema.Literals([
  "control-plane-server",
  "etcd",
  "worker",
  "storage",
  "model-jobs",
  "isolated-work",
]);
const TrustBoundary = Schema.Literals([
  "general",
  "work-t3",
  "nas-local",
  "isolated-synthetic",
  "untrusted",
]);
const K3sRole = Schema.Literals(["server", "worker"]);
const PinnedException = Schema.Literals([
  "work-t3",
  "desktop-only-docker",
  "nas",
  "gpu",
]);
const FilesystemUse = Schema.Literals([
  "etcd-data",
  "storage",
  "model-cache",
  "isolated-scratch",
]);
const MountStatus = Schema.Literals([
  "mounted",
  "missing",
  "wrong-mount",
  "unknown",
]);

export const FleetTimestamp = Schema.String.check(
  Schema.isPattern(
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/u
  ),
  Schema.makeFilter((value) => {
    const day = value.slice(0, 10);
    const midnight = DateTime.make(`${day}T00:00:00Z`);
    return (
      Option.isSome(DateTime.make(value)) &&
      Option.isSome(midnight) &&
      DateTime.formatIsoDateUtc(midnight.value) === day &&
      Number(value.slice(11, 13)) < 24
    );
  })
);
export const FleetK3sVersion = Schema.String.check(
  Schema.isPattern(/^v\d+\.\d+\.\d+\+k3s\d+$/u)
);

const FilesystemIntent = Schema.Struct({
  approvedUse: FilesystemUse,
  filesystemId: LogicalId,
  mountPath: Schema.optional(PrivateRef),
});

const DeclaredHostIntent = Schema.Struct({
  addressRef: Schema.optional(LogicalId),
  approvedRoles: Schema.Array(ApprovedRole),
  availability: Availability,
  expectedK3sRole: K3sRole,
  filesystems: Schema.Array(FilesystemIntent),
  hardwareId: Schema.optional(PrivateRef),
  id: LogicalId,
  membership: Membership,
  nicRef: Schema.optional(LogicalId),
  pinnedExceptions: Schema.Array(PinnedException),
  privateAddress: Schema.optional(PrivateRef),
  state: HostState,
  workloadTrustBoundaries: Schema.Array(TrustBoundary),
});
export type DeclaredHostIntent = typeof DeclaredHostIntent.Type;

export const FleetInventory = Schema.Struct({
  hosts: Schema.Array(DeclaredHostIntent),
  schemaVersion: SchemaVersion,
});
export type FleetInventory = typeof FleetInventory.Type;

const FilesystemEvidence = {
  filesystemId: LogicalId,
  freeBytes: KnownCount,
  localVolumeTies: Schema.Array(LogicalId),
  mountStatus: MountStatus,
};
const FilesystemObservation = Schema.Struct({
  ...FilesystemEvidence,
  approvedUse: Schema.Union([FilesystemUse, Unknown]),
  mountPath: Schema.optional(PrivateRef),
});
const Allocatable = Schema.Struct({
  cpuCores: Schema.NullOr(Schema.Union([PositiveOrZero, Unknown])),
  memoryBytes: Schema.NullOr(KnownCount),
});
const Gpu = Schema.Struct({
  allocatableDevices: KnownCount,
  installed: KnownBoolean,
  pluginReady: KnownBoolean,
});
const K3sEvidence = Schema.Struct({
  role: Schema.Union([K3sRole, Schema.Literals(["none", "unknown"])]),
  version: Schema.Union([
    FleetK3sVersion,
    Schema.Literals(["none", "unknown"]),
  ]),
});
const NetworkEvidence = {
  connectionType: Schema.Literals(["ethernet", "wifi", "unknown"]),
  defaultRouteCount: KnownCount,
  dhcpReservation: Schema.Literals(["verified", "unverified", "unknown"]),
  nicCount: KnownCount,
};
const TimeSync = Schema.Literals(["synced", "unsynced", "unknown"]);

const ObservedHostState = Schema.Struct({
  allocatable: Allocatable,
  filesystems: Schema.Array(FilesystemObservation),
  gpu: Gpu,
  hardwareId: Schema.optional(PrivateRef),
  id: LogicalId,
  k3s: K3sEvidence,
  network: Schema.Struct({
    ...NetworkEvidence,
    addressRef: Schema.optional(LogicalId),
    nicRef: Schema.optional(LogicalId),
    privateAddress: Schema.optional(PrivateRef),
  }),
  observedAt: FleetTimestamp,
  reachable: KnownBoolean,
  timeSync: TimeSync,
});
export type ObservedHostState = typeof ObservedHostState.Type;

export const FleetObservation = Schema.Struct({
  hosts: Schema.Array(ObservedHostState),
  schemaVersion: SchemaVersion,
});
export type FleetObservation = typeof FleetObservation.Type;

export const FleetFixture = Schema.Struct({
  inventory: FleetInventory,
  observed: FleetObservation,
});
export type FleetFixture = typeof FleetFixture.Type;

const FleetBlockerCode = Schema.Literals([
  "DUPLICATE_HOST_ID",
  "DUPLICATE_HARDWARE_ID",
  "DUPLICATE_ADDRESS",
  "AMBIGUOUS_NIC",
  "AMBIGUOUS_DEFAULT_ROUTE",
  "UNVERIFIED_NETWORK",
  "STALE_OBSERVATION",
  "MISSING_OBSERVATION",
  "INVENTORY_MISMATCH",
  "TIME_SYNC_UNHEALTHY",
  "MISSING_MOUNT",
  "WRONG_MOUNT",
  "UNSUPPORTED_K3S_VERSION",
  "MISMATCHED_ROLE",
  "MISSING_GPU_PLUGIN",
  "NO_ALLOCATABLE_GPU",
  "UNAPPROVED_ROLE",
  "UNAPPROVED_NODE",
  "UNAPPROVED_TRUST_BOUNDARY",
  "INTERMITTENT_AVAILABILITY",
  "UNKNOWN_AVAILABILITY",
  "UNKNOWN_HARDWARE",
  "LOCAL_VOLUME_TIE",
  "UNREACHABLE_NODE",
  "INSUFFICIENT_FREE_BYTES",
]);
export type FleetBlockerCode = typeof FleetBlockerCode.Type;

const Eligibility = Schema.Struct({
  eligible: Schema.Boolean,
  reasons: Schema.Array(FleetBlockerCode),
});
const FleetHostReport = Schema.Struct({
  blockers: Schema.Array(FleetBlockerCode),
  eligibility: Schema.Struct({
    etcd: Eligibility,
    isolatedWork: Eligibility,
    modelJobs: Eligibility,
    storage: Eligibility,
    worker: Eligibility,
  }),
  filesystems: Schema.Array(
    Schema.Struct({
      ...FilesystemEvidence,
      approvedUse: Schema.Union([FilesystemUse, Unknown]),
      blockers: Schema.Array(FleetBlockerCode),
    })
  ),
  id: LogicalId,
  intent: Schema.NullOr(
    Schema.Struct({
      approvedRoles: Schema.Array(ApprovedRole),
      availability: Availability,
      expectedK3sRole: K3sRole,
      membership: Membership,
      pinnedExceptions: Schema.Array(PinnedException),
      state: HostState,
      workloadTrustBoundaries: Schema.Array(TrustBoundary),
    })
  ),
  observed: Schema.NullOr(
    Schema.Struct({
      allocatable: Allocatable,
      gpu: Gpu,
      k3s: K3sEvidence,
      network: Schema.Struct(NetworkEvidence),
      observedAt: FleetTimestamp,
      reachable: KnownBoolean,
      timeSync: TimeSync,
    })
  ),
});
export type FleetHostReport = typeof FleetHostReport.Type;

const Quorum = Schema.Struct({
  intendedServerIds: Schema.Array(LogicalId),
  profile: Schema.Literals(["single-server-risk", "three-server-ha-target"]),
  targetVotingServers: Schema.Literals([1, 3]),
});
export const FleetReport = Schema.Struct({
  evaluatedAt: FleetTimestamp,
  expectedK3sVersion: FleetK3sVersion,
  hosts: Schema.Array(FleetHostReport),
  maxAgeHours: Schema.Finite.check(Schema.isGreaterThan(0)),
  quorum: Quorum,
  schemaVersion: SchemaVersion,
});
export type FleetReport = typeof FleetReport.Type;

const OnboardingPath = Schema.Struct({
  hostIds: Schema.Array(LogicalId),
  instructions: Schema.Array(Schema.String),
});
export const FleetOnboardingPlan = Schema.Struct({
  ...FleetReport.fields,
  onboarding: Schema.Struct({
    approvalChecklist: Schema.Array(Schema.String),
    bootstrapWarning: Schema.String,
    heldCandidateIds: Schema.Array(LogicalId),
    intendedServer: OnboardingPath,
    newWorker: OnboardingPath,
    preserve: Schema.Array(Schema.String),
    registrationTaint: Schema.Struct({
      candidateIds: Schema.Array(LogicalId),
      flag: Schema.Literal(
        "--node-taint=homelab.io/unapproved=true:NoSchedule"
      ),
    }),
    removalChecklist: Schema.Array(Schema.String),
  }),
});
export type FleetOnboardingPlan = typeof FleetOnboardingPlan.Type;
