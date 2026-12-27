import { isIP } from "node:net";

import type {
  DeclaredHostIntent,
  FleetBlockerCode,
  FleetFixture,
  FleetHostReport,
  FleetOnboardingPlan,
  FleetReport,
  ObservedHostState,
} from "@homelab/domain/fleet";

type FleetSettings = Pick<
  FleetReport,
  "evaluatedAt" | "maxAgeHours" | "expectedK3sVersion"
>;
interface HostContext {
  id: string;
  intent: DeclaredHostIntent | undefined;
  observed: ObservedHostState | undefined;
  duplicateId: boolean;
  duplicateAddress: boolean;
  duplicateHardware: boolean;
}

const unique = <T>(values: Iterable<T>): T[] => [...new Set(values)];

const groupBy = <T>(values: readonly T[], getId: (value: T) => string) => {
  const groups = new Map<string, T[]>();
  for (const value of values) {
    const id = getId(value);
    const group = groups.get(id);
    if (group) {
      group.push(value);
    } else {
      groups.set(id, [value]);
    }
  }
  return groups;
};

const addressKey = (address: string): string => {
  const value = address.trim().toLowerCase();
  if (isIP(value) === 6) {
    const [ip, zone] = value.split("%");
    return (
      new URL(`http://[${ip}]/`).hostname +
      (zone === undefined ? "" : `%${zone}`)
    );
  }
  if (/^[\da-f]{2}(?:[:-][\da-f]{2}){5}$/u.test(value)) {
    return value.replaceAll("-", ":");
  }
  return value;
};

const findAddressConflicts = ({ inventory, observed }: FleetFixture) => {
  const owners = new Map<string, Set<string>>();
  const add = (id: string, addressRef?: string, privateAddress?: string) => {
    const address = privateAddress?.trim();
    const keys = [
      ...(addressRef === undefined ? [] : [`ref:${addressRef}`]),
      ...(address ? [`private:${addressKey(address)}`] : []),
    ];
    for (const key of keys) {
      const ids = owners.get(key) ?? new Set<string>();
      ids.add(id);
      owners.set(key, ids);
    }
  };
  for (const host of inventory.hosts) {
    add(host.id, host.addressRef, host.privateAddress);
  }
  for (const host of observed.hosts) {
    add(host.id, host.network.addressRef, host.network.privateAddress);
  }
  return new Set(
    [...owners.values()]
      .filter((ids) => ids.size > 1)
      .flatMap((ids) => [...ids])
  );
};

const findHardwareConflicts = ({ inventory, observed }: FleetFixture) => {
  const byHardware = groupBy(
    [...inventory.hosts, ...observed.hosts],
    (host) => host.hardwareId?.trim() ?? ""
  );
  byHardware.delete("");
  return new Set(
    [...byHardware.values()]
      .map((hosts) => unique(hosts.map((host) => host.id)))
      .filter((ids) => ids.length > 1)
      .flat()
  );
};

const expectedMatches = (
  expected: string | undefined,
  actual: string | undefined,
  normalize = (value: string) => value
): boolean =>
  expected === undefined ||
  (actual !== undefined && normalize(expected) === normalize(actual));

const mountEvidence = (
  wanted: DeclaredHostIntent["filesystems"][number] | undefined,
  seen: ObservedHostState["filesystems"][number] | undefined
): FleetHostReport["filesystems"][number]["mountStatus"] => {
  const status = seen?.mountStatus ?? "unknown";
  if (
    seen &&
    wanted &&
    (wanted.approvedUse !== seen.approvedUse ||
      (status === "mounted" &&
        !expectedMatches(wanted.mountPath, seen.mountPath)))
  ) {
    return "wrong-mount";
  }
  return status;
};

const summarizeFilesystems = (
  intent: DeclaredHostIntent | undefined,
  observed: ObservedHostState | undefined
): FleetHostReport["filesystems"] => {
  const expected = groupBy(intent?.filesystems ?? [], (fs) => fs.filesystemId);
  const actual = groupBy(observed?.filesystems ?? [], (fs) => fs.filesystemId);
  return unique([...expected.keys(), ...actual.keys()]).map((filesystemId) => {
    const declared = expected.get(filesystemId) ?? [];
    const measured = actual.get(filesystemId) ?? [];
    const [wanted] = declared;
    const [seen] = measured;
    const blockers: FleetBlockerCode[] = [];
    const localVolumeTies = unique(
      measured.flatMap((fs) => fs.localVolumeTies)
    );
    const mountStatus = mountEvidence(wanted, seen);
    if (declared.length > 1 || measured.length > 1 || wanted === undefined) {
      blockers.push("INVENTORY_MISMATCH");
    }
    if (
      (wanted && (mountStatus === "missing" || mountStatus === "unknown")) ||
      !seen
    ) {
      blockers.push("MISSING_MOUNT");
    } else if (mountStatus === "wrong-mount") {
      blockers.push("WRONG_MOUNT");
    }
    const freeBytes = seen?.freeBytes ?? "unknown";
    if (wanted && (freeBytes === "unknown" || freeBytes === 0)) {
      blockers.push("INSUFFICIENT_FREE_BYTES");
    }
    if (localVolumeTies.length > 0) {
      blockers.push("LOCAL_VOLUME_TIE");
    }
    return {
      approvedUse: wanted?.approvedUse ?? "unknown",
      blockers,
      filesystemId,
      freeBytes,
      localVolumeTies,
      mountStatus,
    };
  });
};

const hasAddress = (
  addressRef: string | undefined,
  privateAddress: string | undefined
): boolean => addressRef !== undefined || Boolean(privateAddress?.trim());

const identityAndNetworkBlockers = (
  intent: DeclaredHostIntent | undefined,
  observed: ObservedHostState
): FleetBlockerCode[] => {
  const { network } = observed;
  const blockers: FleetBlockerCode[] = [];
  if (network.nicCount !== 1) {
    blockers.push("AMBIGUOUS_NIC");
  }
  if (network.defaultRouteCount !== 1) {
    blockers.push("AMBIGUOUS_DEFAULT_ROUTE");
  }
  if (
    network.connectionType !== "ethernet" ||
    network.dhcpReservation !== "verified" ||
    !hasAddress(network.addressRef, network.privateAddress) ||
    (intent?.membership === "candidate" &&
      !hasAddress(intent.addressRef, intent.privateAddress))
  ) {
    blockers.push("UNVERIFIED_NETWORK");
  }
  if (
    intent &&
    (!expectedMatches(intent.addressRef, network.addressRef) ||
      !expectedMatches(intent.nicRef, network.nicRef) ||
      !expectedMatches(
        intent.privateAddress?.trim() || undefined,
        network.privateAddress,
        addressKey
      ) ||
      !expectedMatches(intent.hardwareId, observed.hardwareId))
  ) {
    blockers.push("INVENTORY_MISMATCH");
  }
  return blockers;
};

const readinessBlockers = (
  {
    intent,
    observed,
    duplicateId,
    duplicateAddress,
    duplicateHardware,
  }: HostContext,
  settings: FleetSettings
): FleetBlockerCode[] => {
  const blockers: FleetBlockerCode[] = [];
  if (duplicateId) {
    blockers.push("DUPLICATE_HOST_ID");
  }
  if (duplicateAddress) {
    blockers.push("DUPLICATE_ADDRESS");
  }
  if (duplicateHardware) {
    blockers.push("DUPLICATE_HARDWARE_ID");
  }
  if (intent?.state !== "enabled") {
    blockers.push("UNAPPROVED_NODE");
  }
  if (!intent) {
    blockers.push("INVENTORY_MISMATCH");
  }
  if (!observed) {
    return [...blockers, "MISSING_OBSERVATION"];
  }
  const ageHours =
    (Date.parse(settings.evaluatedAt) - Date.parse(observed.observedAt)) /
    3_600_000;
  if (ageHours < 0 || ageHours > settings.maxAgeHours) {
    blockers.push("STALE_OBSERVATION");
  }
  if (observed.reachable !== true) {
    blockers.push("UNREACHABLE_NODE");
  }
  blockers.push(...identityAndNetworkBlockers(intent, observed));
  if (observed.timeSync !== "synced") {
    blockers.push("TIME_SYNC_UNHEALTHY");
  }
  blockers.push(...k3sBlockers(intent, observed, settings.expectedK3sVersion));
  const { cpuCores, memoryBytes } = observed.allocatable;
  if (
    typeof cpuCores !== "number" ||
    cpuCores <= 0 ||
    typeof memoryBytes !== "number" ||
    memoryBytes <= 0
  ) {
    blockers.push("UNKNOWN_HARDWARE");
  }
  return blockers;
};

const k3sBlockers = (
  intent: DeclaredHostIntent | undefined,
  observed: ObservedHostState,
  expectedVersion: string
): FleetBlockerCode[] => {
  const blockers: FleetBlockerCode[] = [];
  const expectedObservedRole =
    intent?.membership === "candidate" ? "none" : intent?.expectedK3sRole;
  if (
    expectedObservedRole !== undefined &&
    observed.k3s.role !== expectedObservedRole
  ) {
    blockers.push("MISMATCHED_ROLE");
  }
  const newUnregistered =
    intent?.membership === "candidate" && observed.k3s.role === "none";
  if (
    !(newUnregistered && observed.k3s.version === "none") &&
    observed.k3s.version !== expectedVersion
  ) {
    blockers.push("UNSUPPORTED_K3S_VERSION");
  }
  return blockers;
};

const eligibility = (reasons: readonly FleetBlockerCode[]) => ({
  eligible: reasons.length === 0,
  reasons: unique(reasons),
});

const gpuReadiness = (
  gpu: ObservedHostState["gpu"] | undefined
): FleetBlockerCode[] => {
  if (gpu?.installed !== true) {
    return ["NO_ALLOCATABLE_GPU"];
  }
  const blockers: FleetBlockerCode[] = [];
  if (gpu.pluginReady !== true) {
    blockers.push("MISSING_GPU_PLUGIN");
  }
  if (gpu.allocatableDevices === "unknown" || gpu.allocatableDevices === 0) {
    blockers.push("NO_ALLOCATABLE_GPU");
  }
  return blockers;
};

const availabilityReadiness = (
  intent: DeclaredHostIntent | undefined
): FleetBlockerCode[] => {
  if (intent?.availability === "always-on") {
    return [];
  }
  return intent?.availability === "intermittent"
    ? ["INTERMITTENT_AVAILABILITY"]
    : ["UNKNOWN_AVAILABILITY"];
};

const evaluateHost = (
  host: HostContext,
  readiness: readonly FleetBlockerCode[]
): FleetHostReport => {
  const { id, intent, observed } = host;
  const filesystems = summarizeFilesystems(intent, observed);
  const role = (
    ...required: DeclaredHostIntent["approvedRoles"]
  ): FleetBlockerCode[] =>
    required.every((name) => intent?.approvedRoles.includes(name))
      ? []
      : ["UNAPPROVED_ROLE"];
  const trust = (
    ...allowed: DeclaredHostIntent["workloadTrustBoundaries"]
  ): FleetBlockerCode[] =>
    intent &&
    intent.workloadTrustBoundaries.includes("untrusted") === false &&
    allowed.some((boundary) =>
      intent.workloadTrustBoundaries.includes(boundary)
    )
      ? []
      : ["UNAPPROVED_TRUST_BOUNDARY"];
  const storage = (use: "etcd-data" | "storage"): FleetBlockerCode[] => {
    const matching = filesystems.filter((fs) => fs.approvedUse === use);
    return matching.length > 0
      ? matching.flatMap((fs) => fs.blockers)
      : ["MISSING_MOUNT"];
  };
  const gpuBlockers = gpuReadiness(observed?.gpu);
  const availability = availabilityReadiness(intent);
  const localTies: FleetBlockerCode[] = filesystems.some(
    (fs) => fs.localVolumeTies.length > 0
  )
    ? ["LOCAL_VOLUME_TIE"]
    : [];
  const roleMismatch: FleetBlockerCode[] =
    intent?.expectedK3sRole === "server" ? [] : ["MISMATCHED_ROLE"];
  return {
    blockers: unique([
      ...readiness,
      ...availability,
      ...filesystems.flatMap((fs) => fs.blockers),
      ...(observed?.gpu.installed === true ? gpuBlockers : []),
    ]),
    eligibility: {
      etcd: eligibility([
        ...readiness,
        ...role("control-plane-server", "etcd"),
        ...roleMismatch,
        ...trust("general"),
        ...availability,
        ...storage("etcd-data"),
        ...localTies,
      ]),
      isolatedWork: eligibility([
        ...readiness,
        ...role("isolated-work"),
        ...trust("isolated-synthetic"),
      ]),
      modelJobs: eligibility([
        ...readiness,
        ...role("model-jobs"),
        ...trust("general"),
        ...gpuBlockers,
      ]),
      storage: eligibility([
        ...readiness,
        ...role("storage"),
        ...trust("general", "nas-local"),
        ...availability,
        ...storage("storage"),
      ]),
      worker: eligibility([
        ...readiness,
        ...role("worker"),
        ...trust("general", "isolated-synthetic"),
        ...(intent?.availability === "unknown" ? availability : []),
        ...(intent?.expectedK3sRole === "worker"
          ? []
          : (["MISMATCHED_ROLE"] as const)),
      ]),
    },
    filesystems,
    id,
    intent: intent
      ? {
          approvedRoles: intent.approvedRoles,
          availability: intent.availability,
          expectedK3sRole: intent.expectedK3sRole,
          membership: intent.membership,
          pinnedExceptions: intent.pinnedExceptions,
          state: intent.state,
          workloadTrustBoundaries: intent.workloadTrustBoundaries,
        }
      : null,
    observed: observed
      ? {
          allocatable: observed.allocatable,
          gpu: observed.gpu,
          k3s: observed.k3s,
          network: {
            connectionType: observed.network.connectionType,
            defaultRouteCount: observed.network.defaultRouteCount,
            dhcpReservation: observed.network.dhcpReservation,
            nicCount: observed.network.nicCount,
          },
          observedAt: observed.observedAt,
          reachable: observed.reachable,
          timeSync: observed.timeSync,
        }
      : null,
  };
};

export const inspectFleet = (
  fixture: FleetFixture,
  settings: FleetSettings
): FleetReport => {
  const intents = groupBy(fixture.inventory.hosts, (host) => host.id);
  const observations = groupBy(fixture.observed.hosts, (host) => host.id);
  const addressConflicts = findAddressConflicts(fixture);
  const hardwareConflicts = findHardwareConflicts(fixture);
  const ready = new Set<string>();
  const hosts = unique([...intents.keys(), ...observations.keys()]).map(
    (id) => {
      const intent = intents.get(id) ?? [];
      const observed = observations.get(id) ?? [];
      const context = {
        duplicateAddress: addressConflicts.has(id),
        duplicateHardware: hardwareConflicts.has(id),
        duplicateId: intent.length > 1 || observed.length > 1,
        id,
        intent: intent.length === 1 ? intent[0] : undefined,
        observed: observed.length === 1 ? observed[0] : undefined,
      };
      const readiness = readinessBlockers(context, settings);
      if (readiness.length === 0) {
        ready.add(id);
      }
      return evaluateHost(context, readiness);
    }
  );
  const existing = hosts.filter(
    (host) => host.intent?.membership === "existing"
  );
  const baselineServers = existing.filter(
    (host) => host.intent?.expectedK3sRole === "server"
  );
  const [baseline] = baselineServers;
  const candidates = hosts.filter(
    (host) => host.intent?.membership === "candidate"
  );
  const baselineReady =
    baseline?.intent?.availability === "always-on" &&
    ready.has(baseline.id) &&
    baseline.filesystems.every(
      (fs) => fs.approvedUse !== "etcd-data" || fs.blockers.length === 0
    );
  const noConflictingServers = hosts.every(
    (host) =>
      host.id === baseline?.id ||
      (host.observed?.k3s.role !== "server" &&
        !host.blockers.includes("DUPLICATE_HOST_ID") &&
        host.intent !== null)
  );
  const targetHa =
    baselineReady &&
    baselineServers.length === 1 &&
    noConflictingServers &&
    candidates.length === 2 &&
    candidates.every((candidate) => candidate.eligibility.etcd.eligible);
  return {
    schemaVersion: "1",
    ...settings,
    hosts,
    quorum: targetHa
      ? {
          intendedServerIds: [...baselineServers, ...candidates].map(
            (host) => host.id
          ),
          profile: "three-server-ha-target",
          targetVotingServers: 3,
        }
      : {
          intendedServerIds:
            baselineServers.length === 1
              ? baselineServers.map((host) => host.id)
              : [],
          profile: "single-server-risk",
          targetVotingServers: 1,
        },
  };
};

export const planFleet = (report: FleetReport): FleetOnboardingPlan => {
  const candidates = report.hosts.filter(
    (host) => host.intent?.membership === "candidate"
  );
  const workerIds = candidates
    .filter((host) => host.eligibility.worker.eligible)
    .map((host) => host.id);
  const serverIds = candidates
    .filter(
      (host) =>
        report.quorum.profile === "three-server-ha-target" &&
        report.quorum.intendedServerIds.includes(host.id)
    )
    .map((host) => host.id);
  return {
    ...report,
    onboarding: {
      approvalChecklist: [
        "Do not enroll held candidates. Reconcile private host identity, wired NIC, DHCP reservation, default route and time sync first.",
        "Verify sustained power, k3s compatibility, allocatable CPU/RAM, filesystems, local volumes, and any required GPU device plugin.",
        "Approve the role, workload trust boundary, isolation and capacity budget explicitly. No automatic workload or data admission.",
        "Set the taint at first registration on new nodes, never after scheduling. Check tolerations and verify only explicitly approved workloads can land before removing the taint.",
        "For HA, verify protected recovery artifacts, a tested restore, independent remote access and reviewed API allowlists before starting.",
      ],
      bootstrapWarning:
        "Planning only. Current bootstrap.ts can grow LVM and initialize a datastore; this tool never executes it.",
      heldCandidateIds: candidates
        .filter(
          (host) => !workerIds.includes(host.id) && !serverIds.includes(host.id)
        )
        .map((host) => host.id),
      intendedServer: {
        hostIds: serverIds,
        instructions: [
          "Select the server path before registration. Do not register intended servers as agents or rerun agent bootstrap as a server.",
          "Use a separately approved quorum transition with verified recovery and keep the registration-time taint on new servers. Do not taint the current server.",
          "Check readiness and quorum between joins and finish at three voters. Do not plan a two-voter resting state or a fourth voter.",
        ],
      },
      newWorker: {
        hostIds: workerIds,
        instructions: [
          "After explicit approval, register only these new hosts as k3s agents with the registration-time taint. Do not install a server or change the datastore.",
          "Intermittent agents provide opportunistic capacity only; do not count them for quorum or durable storage.",
        ],
      },
      preserve: [
        "Keep the existing server and Work T3 pinned on agent-1; preserve desktop-only Docker, NAS and GPU dependencies.",
        "Do not reschedule pinned workloads or infer failover from capacity. Never taint existing nodes.",
      ],
      registrationTaint: {
        candidateIds: candidates
          .filter(
            (host) =>
              host.intent?.state !== "disabled" &&
              host.observed?.k3s.role === "none" &&
              !host.blockers.includes("DUPLICATE_HOST_ID")
          )
          .map((host) => host.id),
        flag: "--node-taint=homelab.io/unapproved=true:NoSchedule",
      },
      removalChecklist: [
        "Withdraw approval and stop new placement. Before draining a new worker, verify local data and pinned workloads are protected; drain and remove only with separate approval.",
        "For a server, stop further joins if checks fail and use the reviewed quorum recovery procedure. Do not remove voters without preserving quorum.",
        "Reconcile the private inventory and re-inspect. Verify the existing server, Work T3, local volumes and dependent workloads before closing the change.",
      ],
    },
  };
};
