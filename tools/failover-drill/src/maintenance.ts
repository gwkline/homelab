import type { Evidence, Finding, Phase, Report } from "./maintenance-schema.ts";

export const defaultMaxAgeSeconds = 300;

interface Assessment {
  readonly target: string;
  readonly phase: Phase;
  readonly now: string;
  readonly maxAgeSeconds?: number;
}

type Category = Finding["category"];
type AddFinding = (
  severity: Finding["severity"],
  code: string,
  message: string,
  remediation: string
) => void;
type Section = (category: Category) => AddFinding;
type Fresh = <T extends { readonly observedAt: string }>(
  category: Category,
  evidence: T | undefined,
  signal?: string
) => T | undefined;

const checkNode = (
  { phase, target }: Assessment,
  node: Evidence["node"],
  add: AddFinding
) => {
  if (!node) {
    return;
  }
  if (node.id !== target) {
    add(
      "unknown",
      "NODE_IDENTITY",
      "Node evidence is for a different target.",
      "Collect evidence for the requested node."
    );
    return;
  }
  if (node.ready === "unknown" || node.cordoned === "unknown") {
    add(
      "unknown",
      "NODE_STATE_UNKNOWN",
      "Node readiness or cordon state is unknown.",
      "Verify current Ready and scheduling status."
    );
  } else if (!node.ready || node.cordoned !== (phase === "post-drain")) {
    add(
      "unsafe",
      "NODE_STATE",
      "Node readiness or cordon state does not match this phase.",
      "Verify the node is Ready and only cordoned at post-drain."
    );
  }
  if (phase !== "post-drain") {
    return;
  }
  if (node.drained === "unknown" || node.remainingWorkloadPods === "unknown") {
    add(
      "unknown",
      "DRAIN_UNKNOWN",
      "Drain completion is unknown.",
      "Confirm the drain finished and account for all remaining pods."
    );
  }
  if (
    node.drained === false ||
    (node.remainingWorkloadPods !== "unknown" && node.remainingWorkloadPods > 0)
  ) {
    add(
      "unsafe",
      "DRAIN_INCOMPLETE",
      "The drain is incomplete or workload pods remain.",
      "Resolve remaining workloads without bypassing eviction policy."
    );
  }
};

const readFleet = (
  target: string,
  fleet: Evidence["fleet"],
  fresh: Fresh,
  add: AddFinding
) => {
  if (!fleet) {
    return;
  }
  const hosts = new Map(
    fleet.hosts.map((host) => [
      host.id,
      host.observedAt !== undefined &&
      !fresh("fleet", { observedAt: host.observedAt })
        ? { ...host, reachable: "unknown" as const }
        : host,
    ])
  );
  if (hosts.size !== fleet.hosts.length || !hosts.has(target)) {
    add(
      "unknown",
      "FLEET_IDENTITY",
      "Fleet evidence does not identify the target and its peers unambiguously.",
      "Verify host identities in inventory and observations."
    );
    return;
  }
  if ([...hosts.values()].some((host) => host.reachable === "unknown")) {
    add(
      "unknown",
      "FLEET_REACHABILITY",
      "Reachability is unknown for at least one host.",
      "Confirm which hosts are currently unavailable."
    );
  }
  if (hosts.get(target)?.reachable === false) {
    add(
      "unsafe",
      "TARGET_UNREACHABLE",
      "The target is unreachable.",
      "Recover the target or follow the interrupted maintenance procedure."
    );
  }
  return hosts;
};
type Hosts = ReturnType<typeof readFleet>;

const assessVoters = (
  { phase, target }: Pick<Assessment, "phase" | "target">,
  voters: NonNullable<Evidence["quorum"]>["members"],
  hosts: NonNullable<Hosts>,
  add: AddFinding
) => {
  const remaining = voters.filter(
    ({ id }) => phase === "return-to-service" || id !== target
  );
  const health = remaining.map(({ id, healthy, started }) => {
    const reachable = hosts.get(id)?.reachable;
    if (reachable === false || started === false || healthy === false) {
      return false;
    }
    return reachable === true && started === true && healthy === true
      ? true
      : "unknown";
  });
  const required = Math.floor(voters.length / 2) + 1;
  if (health.filter((state) => state !== false).length < required) {
    add(
      "unsafe",
      "QUORUM_LOSS",
      "Too few healthy voters would remain without the target or have returned.",
      "Keep healthy voters up and restore quorum before resuming maintenance."
    );
  } else if (health.includes("unknown")) {
    add(
      "unknown",
      "QUORUM_HEALTH",
      "The actual health of remaining voters is unknown.",
      "Verify started state and datastore health, not just Kubernetes Ready."
    );
  } else if (phase === "return-to-service" && health.includes(false)) {
    add(
      "unsafe",
      "QUORUM_NOT_RECOVERED",
      "Not all datastore voters have recovered.",
      "Restore all voters before handling another node."
    );
  }
  if (voters.length === 2 || voters.length > 3) {
    add(
      "unsafe",
      "QUORUM_UNSUPPORTED",
      "Voting membership is outside the supported one- or three-voter profiles.",
      "Resolve the datastore topology with the quorum runbook before maintenance."
    );
  }
};

const checkQuorum = (
  { phase, target }: Assessment,
  quorum: Evidence["quorum"],
  hosts: Hosts,
  add: AddFinding
) => {
  if (!quorum) {
    return;
  }
  if (!hosts || quorum.datastore === "unknown") {
    add(
      "unknown",
      "QUORUM_TOPOLOGY",
      "Datastore topology or the fleet is unknown.",
      "Confirm the datastore type, members and fleet reachability."
    );
    return;
  }
  const servers = [...hosts.values()].filter(
    ({ role }) => role === "control-plane"
  );
  if (quorum.datastore === "standalone") {
    if (servers.length !== 1 || quorum.members.length > 0) {
      add(
        "unknown",
        "QUORUM_TOPOLOGY",
        "Standalone datastore evidence contradicts fleet or membership evidence.",
        "Verify the single control plane and datastore type."
      );
    } else if (
      servers[0]?.reachable === false ||
      (phase !== "return-to-service" && servers[0]?.id === target)
    ) {
      add(
        "unsafe",
        "SOLE_CONTROL_PLANE",
        "The sole control plane is unavailable or would be taken offline.",
        "Keep the control plane online and use a separate reviewed outage plan."
      );
    }
    return;
  }
  const { members } = quorum;
  if (
    new Set(members.map(({ id }) => id)).size !== members.length ||
    servers.some(({ id }) => !members.some((member) => member.id === id)) ||
    members.some(
      ({ id, voter }) =>
        hosts.get(id)?.role !== "control-plane" || voter === "unknown"
    )
  ) {
    add(
      "unknown",
      "QUORUM_MEMBERSHIP",
      "Voting membership is incomplete or conflicts with inventory.",
      "Confirm membership from the datastore and reconcile host IDs."
    );
    return;
  }
  const voters = members.filter(({ voter }) => voter === true);
  if (voters.length === 0) {
    add(
      "unknown",
      "QUORUM_MEMBERSHIP",
      "No voters are confirmed.",
      "Capture current datastore voting membership."
    );
    return;
  }
  assessVoters({ phase, target }, voters, hosts, add);
};

const plannedOutage = (phase: Phase) =>
  phase === "return-to-service" ? "unsafe" : "approval-required";

const checkPlacement = (
  { phase, target }: Assessment,
  placement: Evidence["placement"],
  hosts: Hosts,
  add: AddFinding
) => {
  if (!placement) {
    return;
  }
  const excluded = new Set(placement.excludedHosts);
  const expected = new Set(
    [...(hosts?.values() ?? [])]
      .filter(({ reachable }) => reachable === false)
      .map(({ id }) => id)
  );
  if (phase !== "return-to-service") {
    expected.add(target);
  }
  if (
    !hosts ||
    excluded.size !== placement.excludedHosts.length ||
    excluded.size !== expected.size ||
    [...expected].some((id) => !excluded.has(id))
  ) {
    add(
      "unknown",
      "PLACEMENT_SCOPE",
      "Placement does not cover the target and the observed set of unavailable hosts for this phase.",
      "Re-run placement against surviving capacity, including existing failures."
    );
  } else if (placement.status === "insufficient") {
    add(
      "unsafe",
      "PLACEMENT_INSUFFICIENT",
      "Surviving capacity cannot host the required workloads.",
      "Restore capacity or resolve placement constraints before maintenance."
    );
  } else if (placement.status === "unknown") {
    add(
      "unknown",
      "PLACEMENT_UNKNOWN",
      "Feasible placement is not proven.",
      "Get a current placement result with a witness."
    );
  } else if (placement.status === "pinned-outage") {
    add(
      plannedOutage(phase),
      "PLACEMENT_PINNED_OUTAGE",
      "A pinned workload cannot run in the assessed placement.",
      "Confirm there is no data safety risk and obtain outage approval; verify recovery on return."
    );
  }
};

const checkCount = (
  add: AddFinding,
  count: number | "unknown",
  code: string,
  signal: string,
  remediation: string,
  severity: Finding["severity"] = "unsafe"
) => {
  if (count === "unknown") {
    add(
      "unknown",
      `${code}_UNKNOWN`,
      `${signal} cannot be ruled out.`,
      remediation
    );
  } else if (count > 0) {
    add(severity, code, `${signal} detected.`, remediation);
  }
};

const checkOperations = (
  operations: Evidence["operations"],
  add: AddFinding
) => {
  if (!operations) {
    return;
  }
  checkCount(
    add,
    operations.otherMaintenance,
    "PEER_MAINTENANCE",
    "Other maintenance",
    "Wait for peers to return to service and confirm their locks are cleared normally."
  );
  checkCount(
    add,
    operations.activeCriticalSessions,
    "ACTIVE_CRITICAL_SESSIONS",
    "Active critical sessions on the target",
    "Wait for sessions to finish and recheck occupancy without reading session contents."
  );
  checkCount(
    add,
    operations.activeWorkerLeases,
    "ACTIVE_WORKER_LEASES",
    "Active worker leases on the target",
    "Wait for lease holders to finish and verify release."
  );
  if (operations.targetMaintenance === "interrupted") {
    add(
      "unsafe",
      "MAINTENANCE_INTERRUPTED",
      "Target maintenance was interrupted.",
      "Reconcile node state and locks with the maintenance owner before proceeding."
    );
  } else if (operations.targetMaintenance === "unknown") {
    add(
      "unknown",
      "MAINTENANCE_UNKNOWN",
      "Target maintenance ownership or state is unknown.",
      "Confirm whether a previous operation left incomplete work."
    );
  }
};

const checkDisruption = (
  disruption: Evidence["disruption"],
  add: AddFinding
) => {
  for (const {
    disruptionsAllowed,
    matchedPodsOnTarget,
  } of disruption?.budgets ?? []) {
    if (matchedPodsOnTarget === 0) {
      continue;
    }
    if (disruptionsAllowed === "unknown" || matchedPodsOnTarget === "unknown") {
      add(
        "unknown",
        "PDB_UNKNOWN",
        "A disruption budget or its target pod matches could not be verified.",
        "Refresh PDB status and target pod matches."
      );
    } else if (disruptionsAllowed < matchedPodsOnTarget) {
      add(
        "unsafe",
        "PDB_BLOCKS_DRAIN",
        "A disruption budget does not permit the matched target pods to be evicted.",
        "Wait for the budget to recover; do not bypass or loosen it."
      );
    }
  }
};

const checkStorage = (
  phase: Phase,
  storage: Evidence["storage"],
  add: AddFinding
) => {
  if (!storage) {
    return;
  }
  if (phase !== "return-to-service") {
    checkCount(
      add,
      storage.localWriters,
      "LOCAL_PV_WRITERS",
      "Local PV writers on the target",
      "Use a separately reviewed storage-safe shutdown procedure."
    );
    checkCount(
      add,
      storage.rwoNodeLocks,
      "RWO_NODE_LOCKS",
      "RWO node locks",
      "Verify writers are stopped and storage is safely detached without force."
    );
  }
  checkCount(
    add,
    storage.rebuilds,
    "STORAGE_REBUILD",
    "Storage rebuilds",
    "Wait for all rebuilds to complete and replicas to be healthy."
  );
  checkCount(
    add,
    storage.backupsOrRestores,
    "BACKUP_OR_RESTORE",
    "Active backup or restore operations",
    "Wait for backups and restores to finish and verify their outcome."
  );

  if (storage.databaseFailover === "unknown") {
    add(
      "unknown",
      "DATABASE_UNKNOWN",
      "Database failover or recovery is unverified.",
      "Check database role, replication and failover evidence."
    );
  } else if (storage.databaseFailover === "unsafe") {
    add(
      "unsafe",
      "DATABASE_UNSAFE",
      "Database failover or recovery is unsafe.",
      "Restore a verified writer and safe replication before proceeding."
    );
  } else if (storage.databaseFailover === "outage-required") {
    add(
      plannedOutage(phase),
      "DATABASE_OUTAGE",
      "Database availability cannot be maintained.",
      "Confirm durability and obtain outage approval; verify database recovery on return."
    );
  }
  const { longhorn } = storage;
  if (longhorn === "not-in-use") {
    return;
  }
  if (
    longhorn === "unknown" ||
    longhorn.placeNow === "blocked" ||
    longhorn.rebuildAfterHostLoss === "blocked" ||
    longhorn.volumes.length === 0
  ) {
    add(
      "unknown",
      "LONGHORN_UNKNOWN",
      "Longhorn placement, rebuild or volume evidence is incomplete.",
      "Collect current Longhorn placement, rebuild and per-volume safety results."
    );
  }
  if (longhorn === "unknown") {
    return;
  }
  if (longhorn.placeNow === "no" || longhorn.rebuildAfterHostLoss === "no") {
    add(
      "unsafe",
      "LONGHORN_REPLICATION",
      "Longhorn cannot place or rebuild the required replicas.",
      "Restore replica health and distinct-host capacity."
    );
  }
  if (longhorn.volumes.some(({ gate }) => gate === "unknown")) {
    add(
      "unknown",
      "LONGHORN_GATE_UNKNOWN",
      "A volume safety gate is unverified.",
      "Verify the volume's writer, fencing and durability evidence."
    );
  }
  if (
    longhorn.volumes.some(
      ({ gate }) => gate === "fencing-required" || gate === "data-loss-risk"
    )
  ) {
    add(
      "unsafe",
      "LONGHORN_VOLUME_UNSAFE",
      "A volume still needs fencing or is at risk of data loss.",
      "Use the storage recovery procedure and never force detach based on this report."
    );
  }
};

const checkWorkloads = (
  phase: Phase,
  workloads: Evidence["workloads"],
  add: AddFinding
) => {
  if (!workloads) {
    return;
  }
  if (phase === "return-to-service") {
    if (workloads.recovered === false) {
      add(
        "unsafe",
        "WORKLOADS_NOT_RECOVERED",
        "Workloads have not recovered.",
        "Check workload readiness and service health before touching another node."
      );
    } else if (workloads.recovered === "unknown") {
      add(
        "unknown",
        "WORKLOAD_RECOVERY_UNKNOWN",
        "Workload recovery is unverified.",
        "Confirm all affected workloads have recovered."
      );
    }
  } else {
    checkCount(
      add,
      workloads.singletonsOnTarget,
      "SINGLETON_OUTAGE",
      "Workload singletons with planned downtime",
      "Confirm a safe outage plan and obtain operator approval.",
      "approval-required"
    );
  }
  if (workloads.topology === "unknown") {
    add(
      "unknown",
      "TOPOLOGY_UNKNOWN",
      "Topology or route dependencies are unverified.",
      "Confirm the surviving paths and dependencies."
    );
  } else if (workloads.topology === "unsafe") {
    add(
      "unsafe",
      "TOPOLOGY_UNSAFE",
      "A required topology or route dependency would be lost or has not recovered.",
      "Restore the required redundant path or dependency."
    );
  } else if (workloads.topology === "outage-required") {
    add(
      plannedOutage(phase),
      "TOPOLOGY_OUTAGE",
      "A topology or route dependency requires downtime.",
      "Approve the planned outage separately and verify dependency recovery."
    );
  }
};

const checkProbes = (
  probes: Evidence["probes"],
  fresh: Fresh,
  add: AddFinding
) => {
  const names = ["api", "dns", "route"] as const;
  for (const name of names) {
    const probe = fresh(
      "probes",
      probes?.[name],
      `${name.toUpperCase()} probe`
    );
    if (!probe) {
      continue;
    }
    if (probe.status === "failed") {
      add(
        "unsafe",
        `PROBE_${name.toUpperCase()}_FAILED`,
        `The ${name.toUpperCase()} probe failed.`,
        "Restore the path and repeat the read-only probe."
      );
    } else if (probe.status !== "green") {
      add(
        "unknown",
        `PROBE_${name.toUpperCase()}_UNKNOWN`,
        `The ${name.toUpperCase()} probe did not establish health.`,
        "Collect a fresh, successful probe result."
      );
    }
  }
};

export const assessMaintenance = (
  evidence: Evidence,
  assessment: Assessment
): Report => {
  const {
    target,
    phase,
    now,
    maxAgeSeconds = defaultMaxAgeSeconds,
  } = assessment;
  const findings: Finding[] = [];
  const section: Section =
    (category) => (severity, code, message, remediation) => {
      if (!findings.some((finding) => finding.code === code)) {
        findings.push({ category, code, message, remediation, severity });
      }
    };
  const fresh: Fresh = (category, input, signal = category) => {
    const age = input
      ? Date.parse(now) - Date.parse(input.observedAt)
      : Number.NaN;
    if (age >= 0 && age <= maxAgeSeconds * 1000) {
      return input;
    }
    section(category)(
      "unknown",
      `${signal.toUpperCase().replaceAll(" ", "_")}_FRESHNESS`,
      `Required ${signal} evidence is missing, stale or in the future.`,
      `Collect fresh ${signal} evidence for this target and phase.`
    );
  };

  if (target !== evidence.target || phase !== evidence.phase) {
    section("node")(
      "unknown",
      "EVIDENCE_SCOPE",
      "Evidence is for a different target or phase.",
      "Collect evidence for this target and phase."
    );
  } else {
    checkNode(assessment, fresh("node", evidence.node), section("node"));
    const hosts = readFleet(
      target,
      fresh("fleet", evidence.fleet),
      fresh,
      section("fleet")
    );
    checkQuorum(
      assessment,
      fresh("quorum", evidence.quorum),
      hosts,
      section("quorum")
    );
    checkPlacement(
      assessment,
      fresh("placement", evidence.placement),
      hosts,
      section("placement")
    );
    checkOperations(
      fresh("operations", evidence.operations),
      section("operations")
    );
    if (phase !== "return-to-service") {
      checkDisruption(
        fresh("disruption", evidence.disruption),
        section("disruption")
      );
    }
    checkStorage(phase, fresh("storage", evidence.storage), section("storage"));
    checkWorkloads(
      phase,
      fresh("workloads", evidence.workloads),
      section("workloads")
    );
    checkProbes(evidence.probes, fresh, section("probes"));
  }

  const precedence = ["unsafe", "unknown", "approval-required"] as const;
  const verdict =
    precedence.find((severity) =>
      findings.some((finding) => finding.severity === severity)
    ) ?? "safe";
  return {
    evaluatedAt: now,
    findings,
    maxAgeSeconds,
    phase,
    schemaVersion: "1",
    target,
    verdict,
  };
};

export const formatMaintenance = (
  report: Report,
  format: "human" | "json"
): string =>
  format === "json"
    ? JSON.stringify(report, null, 2)
    : [
        `${report.phase}: ${report.verdict} (${report.target} at ${report.evaluatedAt})`,
        ...report.findings.map(
          ({ severity, code, message, remediation }) =>
            `- [${severity}] ${code}: ${message} Next: ${remediation}`
        ),
      ].join("\n");
