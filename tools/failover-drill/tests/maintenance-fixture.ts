import type { Evidence, Phase } from "../src/maintenance-schema.ts";

export const observedAt = "2026-01-01T00:00:00Z";
export const now = "2026-01-01T00:01:00Z";

const voterIds = ["test-server-a", "test-server-b", "test-server-c"];
const probe = { observedAt, status: "green" } as const;

export const healthyEvidence = (
  phase: Phase = "pre-drain",
  target = "test-server-a"
) =>
  ({
    schemaVersion: "1",
    phase,
    target,
    disruption: { budgets: [], observedAt },
    fleet: {
      hosts: [
        ...voterIds.map(
          (id) => ({ id, reachable: true, role: "control-plane" }) as const
        ),
        { id: "test-optional", reachable: false, role: "optional-worker" },
      ],
      observedAt,
    },
    node: {
      cordoned: phase === "post-drain",
      drained: phase === "post-drain",
      id: target,
      observedAt,
      ready: true,
      remainingWorkloadPods: 0,
    },
    operations: {
      activeCriticalSessions: 0,
      activeWorkerLeases: 0,
      observedAt,
      otherMaintenance: 0,
      targetMaintenance: phase === "post-drain" ? "planned" : "none",
    },
    placement: {
      excludedHosts:
        phase === "return-to-service"
          ? ["test-optional"]
          : ["test-optional", target],
      observedAt,
      status: "feasible",
    },
    probes: { api: probe, dns: probe, route: probe },
    quorum: {
      datastore: "embedded-etcd",
      members: voterIds.map((id) => ({
        healthy: true,
        id,
        started: true,
        voter: true,
      })),
      observedAt,
    },
    storage: {
      backupsOrRestores: 0,
      databaseFailover: "ready",
      localWriters: 0,
      longhorn: {
        placeNow: "yes",
        rebuildAfterHostLoss: "yes",
        volumes: [{ gate: "clear" }],
      },
      observedAt,
      rebuilds: 0,
      rwoNodeLocks: 0,
    },
    workloads: {
      observedAt,
      recovered: true,
      singletonsOnTarget: 0,
      topology: "redundant",
    },
  }) satisfies Evidence;

export const standaloneEvidence = (): Evidence => {
  const base = healthyEvidence();
  return {
    ...base,
    fleet: {
      ...base.fleet,
      hosts: base.fleet.hosts.filter(
        ({ id, role }) => id === base.target || role === "optional-worker"
      ),
    },
    quorum: { datastore: "standalone", members: [], observedAt },
    storage: { ...base.storage, longhorn: "not-in-use" },
  };
};

export const optionalWorkerEvidence = (): Evidence => {
  const base = healthyEvidence("pre-drain", "test-optional");
  return {
    ...base,
    fleet: {
      ...base.fleet,
      hosts: base.fleet.hosts.map((host) => ({ ...host, reachable: true })),
    },
    placement: {
      ...base.placement,
      excludedHosts: [base.target],
      status: "pinned-outage",
    },
    workloads: { ...base.workloads, singletonsOnTarget: 1 },
  };
};
