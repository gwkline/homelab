import { DateTime, Option, Schema } from "effect";

// Field names follow the fleet inventory contract (@homelab/domain/fleet, #974),
// so the same private inventory and observation files can be passed here.
// Those two decode as subsets; the server evidence below is strict so a token or
// key pasted into it is rejected rather than carried along.

const SchemaVersion = Schema.Literal("1");
const LogicalId = Schema.String.check(
  Schema.isPattern(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u),
  Schema.isMaxLength(63),
  Schema.makeFilter((id) => !/^[\da-f]{2}(?:-[\da-f]{2}){5}$/u.test(id))
);
const Timestamp = Schema.String.check(
  Schema.isPattern(
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/u
  ),
  Schema.makeFilter((value) => Option.isSome(DateTime.make(value)))
);
const Unknown = Schema.Literal("unknown");
const KnownBoolean = Schema.Union([Schema.Boolean, Unknown]);
const KnownCount = Schema.Union([Schema.Natural, Unknown]);
const Verification = Schema.Literals(["verified", "unverified", "unknown"]);
const Presence = Schema.Literals(["present", "absent", "unknown"]);
const TestResult = Schema.Literals(["passed", "failed", "untested"]);
const KnownStrings = Schema.Union([Schema.Array(Schema.String), Unknown]);

const Inventory = Schema.Struct({
  hosts: Schema.Array(
    Schema.Struct({
      approvedRoles: Schema.Array(Schema.String),
      availability: Schema.Literals(["always-on", "intermittent", "unknown"]),
      expectedK3sRole: Schema.Literals(["server", "worker"]),
      id: LogicalId,
      membership: Schema.Literals(["existing", "candidate"]),
      state: Schema.Literals(["enabled", "pending", "disabled"]),
    })
  ),
  schemaVersion: SchemaVersion,
});

const Observation = Schema.Struct({
  hosts: Schema.Array(
    Schema.Struct({
      id: LogicalId,
      k3s: Schema.Struct({
        role: Schema.Literals(["server", "worker", "none", "unknown"]),
      }),
      network: Schema.Struct({
        connectionType: Schema.Literals(["ethernet", "wifi", "unknown"]),
        defaultRouteCount: KnownCount,
        dhcpReservation: Verification,
        nicCount: KnownCount,
      }),
      observedAt: Timestamp,
      reachable: KnownBoolean,
      timeSync: Schema.Literals(["synced", "unsynced", "unknown"]),
    })
  ),
  schemaVersion: SchemaVersion,
});

const CriticalConfig = Schema.Struct({
  clusterCidr: Schema.String,
  clusterDns: Schema.String,
  clusterDomain: Schema.String,
  disable: KnownStrings,
  disableCloudController: KnownBoolean,
  disableHelmController: KnownBoolean,
  disableKubeProxy: KnownBoolean,
  disableNetworkPolicy: KnownBoolean,
  egressSelectorMode: Schema.String,
  embeddedRegistry: KnownBoolean,
  flannelBackend: Schema.String,
  secretsEncryption: KnownBoolean,
  serviceCidr: Schema.String,
});

const ServerEvidence = Schema.Struct({
  access: Schema.Literals(["ok", "inaccessible"]),
  clusterCaRef: LogicalId,
  config: CriticalConfig,
  dataDir: Schema.Literals(["default", "custom", "unknown"]),
  datastore: Schema.Struct({
    etcdMemberDirectory: Presence,
    externalEndpoint: Schema.Literals(["set", "unset", "unknown"]),
    sqliteStateDb: Presence,
  }),
  encryption: Schema.Struct({
    hashesMatch: KnownBoolean,
    status: Schema.Literals(["enabled", "disabled", "unknown"]),
  }),
  id: LogicalId,
  identityRef: LogicalId,
  ready: KnownBoolean,
  tlsSans: KnownStrings,
  version: Schema.String,
});

const EtcdMember = Schema.Struct({
  healthy: KnownBoolean,
  id: LogicalId,
  learner: Schema.Boolean,
  started: Schema.Boolean,
});

export const ServerTransitionEvidence = Schema.Struct({
  collectedAt: Timestamp,
  dns: Schema.Union([
    Schema.Struct({
      readyNodes: Schema.Natural,
      readyReplicas: Schema.Natural,
    }),
    Unknown,
  ]),
  etcdMembers: Schema.Union([Schema.Array(EtcdMember), Unknown]),
  hardware: Schema.Array(
    Schema.Struct({
      id: LogicalId,
      independentBoot: Verification,
      ssd: Schema.Literals(["suitable", "unsuitable", "unknown"]),
      walFsyncP99Ms: Schema.Union([
        Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
        Unknown,
      ]),
    })
  ),
  join: Schema.Struct({
    attendedWindow: Schema.Boolean,
    failed: Schema.Array(LogicalId),
    inProgress: Schema.Array(LogicalId),
  }),
  network: Schema.Struct({
    apiEndpoints: KnownStrings,
    // One list per policy, so a stale policy cannot hide behind an updated one.
    appliedPolicyCidrs: Schema.Union([
      Schema.Array(Schema.Array(Schema.String)),
      Unknown,
    ]),
    failoverTest: TestResult,
    l2: Schema.Array(
      Schema.Struct({
        id: LogicalId,
        sameSegment: KnownBoolean,
        vrrpAllowed: KnownBoolean,
      })
    ),
    serverAddresses: Schema.Array(
      Schema.Struct({ address: Schema.String, id: LogicalId })
    ),
    vip: Schema.String,
    vipExclusivity: Schema.Literals(["verified", "conflict", "unknown"]),
    vipHolders: Schema.Union([Schema.Array(LogicalId), Unknown]),
    vipReadyz: TestResult,
  }),
  recovery: Schema.Struct({
    backup: Schema.NullOr(
      Schema.Struct({
        includes: Schema.Array(
          Schema.Literals([
            "datastore",
            "token",
            "encryption-config",
            "k3s-config",
            "systemd-unit",
          ])
        ),
        offHost: KnownBoolean,
        protected: KnownBoolean,
        serverIdentityRef: LogicalId,
        takenAt: Timestamp,
        verified: KnownBoolean,
      })
    ),
    restoreRehearsal: TestResult,
    volumeBackup: Verification,
  }),
  remoteFallback: Schema.Struct({
    offLan: KnownBoolean,
    result: TestResult,
    testedAt: Schema.NullOr(Timestamp),
  }),
  schemaVersion: SchemaVersion,
  servers: Schema.Array(ServerEvidence),
});

export const QuorumGateInventory = Inventory;
export const QuorumGateObservation = Observation;
export const QuorumGateFixture = Schema.Struct({
  evidence: ServerTransitionEvidence,
  inventory: Inventory,
  observed: Observation,
});
export type QuorumGateFixture = typeof QuorumGateFixture.Type;
