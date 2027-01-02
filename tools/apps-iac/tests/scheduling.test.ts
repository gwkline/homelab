import { describe, expect, it } from "vitest";

import { podSchedulingViolations } from "../src/durability.ts";
import type { KubeObject } from "../src/objects.ts";
import {
  analyzeClusterCapacity,
  buildOptInSchedulingProfile,
  discretionaryCompute,
  effectivePodRequests,
  homelabSchedulingPolicy,
  schedulingPolicyViolations,
  trustedIsolatedWorkBuilds,
} from "../src/scheduling.ts";
import type { SchedulingHost } from "../src/scheduling.ts";

const consoleKey = "agents/Deployment/console";
const workKey = "work/StatefulSet/work-t3code-desktop";
const hostname = "kubernetes.io/hostname";
const worker = "agent-1";
const server = "server-1";
const newcomer = "candidate-a";
const candidate = "candidate-b";
const defaults = { cpu: "1", memory: "1024" };

const host = (
  id: string,
  cpuCores = 4,
  memoryBytes = 4096,
  changes: Partial<SchedulingHost> = {}
): SchedulingHost => ({
  intent: {
    id,
    membership: id.startsWith("candidate") ? "candidate" : "existing",
    state: "enabled",
    availability: id === worker ? "intermittent" : "always-on",
    approvedRoles: ["worker", "model-jobs"],
    workloadTrustBoundaries:
      id === worker ? ["general", "work-t3", "nas-local"] : ["general"],
    pinnedExceptions: id === worker ? ["work-t3", "nas", "gpu"] : [],
  },
  observed: {
    id,
    reachable: true,
    allocatable: { cpuCores, memoryBytes },
    gpu: { installed: false, pluginReady: false, allocatableDevices: 0 },
  },
  nodeName: id,
  labels: { [hostname]: id },
  taints: [],
  ready: true,
  unschedulable: false,
  additionalAllocatable: { "ephemeral-storage": 100 },
  reservations: {
    systemOutsideAllocatable: {},
    interactiveSpare: {},
    otherPodRequests: {},
  },
  ...changes,
});

const deployment = (
  name = "console",
  replicas = 2,
  requests = defaults,
  extra: Readonly<Record<string, unknown>> = {},
  namespace = "agents",
  kind = "Deployment"
): KubeObject => ({
  apiVersion: "apps/v1",
  kind,
  metadata: { name, namespace },
  spec: {
    replicas,
    selector: { matchLabels: { app: name } },
    template: {
      metadata: { labels: { app: name } },
      spec: { containers: [{ name, resources: { requests } }], ...extra },
    },
  },
});

const work = (extra: Readonly<Record<string, unknown>> = {}) =>
  deployment("work-t3code-desktop", 1, undefined, extra, "work", "StatefulSet");

const ready = (...hosts: readonly string[]) =>
  hosts.map((hostId) => ({ hostId }));

describe("read-only N-1 capacity", () => {
  it("distinguishes a two-node fit, actual spread and backend/ingress readiness", () => {
    const report = analyzeClusterCapacity({
      hosts: [host(server), host(worker)],
      objects: [deployment(), work({ nodeSelector: { [hostname]: worker } })],
      evidence: {
        [consoleKey]: {
          readyReplicas: ready(server, worker),
          backendReadiness: "ready",
          ingressReadiness: "not-ready",
        },
        [workKey]: { readyReplicas: ready(worker) },
      },
    });
    expect(report.current.workloads[consoleKey]).toMatchObject({
      outcome: "host-redundant",
      schedulability: "fits",
      observedCoLocated: false,
      backendReadiness: "ready",
      ingressReadiness: "not-ready",
    });
    expect(report.hostLoss[1]?.workloads[consoleKey]).toMatchObject({
      outcome: "schedulable-after-recovery",
      schedulability: "fits",
      witnessCoLocated: true,
      ingressReadiness: "unknown",
    });
    expect(report.hostLoss[1]?.placement).toMatchObject({
      kind: "witness",
      remainingByHost: { [worker]: { cpu: 1000, memory: 1024 } },
    });
    expect(report.hostLoss[0]?.workloads[workKey]?.outcome).toBe(
      "pinned-outage"
    );
  });

  it("reports actual co-location even when the placement witness spreads replicas", () => {
    const report = analyzeClusterCapacity({
      hosts: [host(worker), host(server)],
      objects: [deployment()],
      evidence: { [consoleKey]: { readyReplicas: ready(worker, worker) } },
    });
    expect(report.current.workloads[consoleKey]).toMatchObject({
      outcome: "currently-ready",
      observedCoLocated: true,
      witnessCoLocated: false,
    });
    expect(report.hostLoss[0]?.workloads[consoleKey]?.outcome).toBe(
      "schedulable-after-recovery"
    );
  });

  it("excludes pending, tainted and cordoned newcomers without assuming a trust grant", () => {
    const pending = host(newcomer);
    const tainted = host(candidate, 4, 4096, {
      taints: [{ key: "staging", value: "pending", effect: "NoSchedule" }],
    });
    const objects = [deployment(), work()];
    const hosts = [
      { ...pending, intent: { ...pending.intent, state: "pending" as const } },
      tainted,
      host(worker),
      host(server),
    ];
    const result = analyzeClusterCapacity({ hosts, objects });
    expect(result.current.placement.kind).toBe("witness");
    expect(result.current.placement).toMatchObject({
      replicas: [
        { hostId: worker },
        { hostId: server },
        { workload: workKey, hostId: worker },
      ],
    });
    const cordoned = { ...tainted, taints: [], unschedulable: true as const };
    expect(
      analyzeClusterCapacity({ hosts: [cordoned], objects: [deployment()] })
        .current.schedulability
    ).toBe("does-not-fit");
  });

  it("proves four-host fits deterministically across every exclusion", () => {
    const hosts = [
      host(worker, 1),
      host(candidate, 1),
      host(server, 1),
      host(newcomer, 1),
    ];
    const objects = [deployment("console", 3)];
    const report = analyzeClusterCapacity({ hosts, objects });
    expect(report).toEqual(
      analyzeClusterCapacity({ hosts: hosts.toReversed(), objects })
    );
    expect(report.hostLoss.map((item) => item.excludedHostId)).toEqual([
      worker,
      newcomer,
      candidate,
      server,
    ]);
    for (const loss of report.hostLoss) {
      expect(loss.placement.kind).toBe("witness");
      if (loss.placement.kind === "witness") {
        const placements = loss.placement.replicas.map(({ hostId }) => hostId);
        expect(new Set(placements).size).toBe(3);
        expect(placements).not.toContain(loss.excludedHostId);
      }
    }
  });

  it("reports a saturated survivor as insufficient and does not count offline capacity", () => {
    const objects = [deployment()];
    const hosts = [host(worker, 1, 4096, { ready: false }), host(server, 1)];
    const report = analyzeClusterCapacity({ hosts, objects });
    expect(report.current.workloads[consoleKey]).toMatchObject({
      outcome: "schedulable-after-recovery",
      schedulability: "does-not-fit",
    });
    expect(report.current.recoveryPlacement?.kind).toBe("witness");
    expect(report.hostLoss[1]?.workloads[consoleKey]?.outcome).toBe(
      "insufficient"
    );
    expect(report.hostLoss[1]?.recoveryPlacement).toBeUndefined();
  });

  it("clears only node-health taints when simulating an offline host's recovery", () => {
    const offline = host(worker, 1, 4096, {
      ready: false,
      taints: [
        { effect: "NoSchedule", key: "node.kubernetes.io/not-ready" },
        { effect: "NoExecute", key: "node.kubernetes.io/unreachable" },
      ],
    });
    const objects = [deployment()];
    const healthy = host(server, 1);
    const report = analyzeClusterCapacity({
      hosts: [healthy, offline],
      objects,
    });
    expect(report.current.schedulability).toBe("does-not-fit");
    expect(report.current.recoveryPlacement).toMatchObject({
      kind: "witness",
      replicas: [{ hostId: worker }, { hostId: server }],
    });
    const fenced = {
      ...offline,
      taints: [
        ...offline.taints,
        { effect: "NoSchedule" as const, key: "dedicated" },
      ],
    };
    expect(
      analyzeClusterCapacity({ hosts: [healthy, fenced], objects }).current
        .recoveryPlacement
    ).toBeUndefined();
  });

  it("rejects fragmented RAM even when total requests fit total CPU and RAM", () => {
    const objects = [deployment("console", 3, { cpu: "1", memory: "2" })];
    const fragmented = [host(server, 2, 3), host(worker, 2, 3)];
    const balanced = [host(server, 2, 2), host(worker, 2, 4)];
    expect(
      analyzeClusterCapacity({ hosts: fragmented, objects }).current
        .schedulability
    ).toBe("does-not-fit");
    expect(
      analyzeClusterCapacity({ hosts: balanced, objects }).current
        .schedulability
    ).toBe("fits");
  });

  it("backtracks rather than overcommitting a host or stopping at a greedy dead end", () => {
    const objects = [
      deployment("console", 1, { cpu: "1", memory: "2" }),
      deployment("console-actions", 1, { cpu: "1", memory: "3" }),
      deployment("knowledge-ingest", 1, { cpu: "1", memory: "3" }),
    ];
    const report = analyzeClusterCapacity({
      hosts: [host(server, 2, 6), host(worker, 2, 2)],
      objects,
    });
    expect(report.current.placement).toMatchObject({
      kind: "witness",
      replicas: [{ hostId: worker }, { hostId: server }, { hostId: server }],
    });
  });

  it("intersects local PV affinity and reports exclusion or conflicting PVs as pinned outage", () => {
    const volumes = (...names: readonly string[]) =>
      names.map((claimName) => ({ persistentVolumeClaim: { claimName } }));
    const bundle = (name: string, node: string): readonly KubeObject[] => [
      {
        apiVersion: "v1",
        kind: "PersistentVolumeClaim",
        metadata: { namespace: "work", name },
        spec: { volumeName: name },
      },
      {
        apiVersion: "v1",
        kind: "PersistentVolume",
        metadata: { name },
        spec: {
          local: {},
          nodeAffinity: {
            required: {
              nodeSelectorTerms: [
                {
                  matchExpressions: [
                    { key: hostname, operator: "In", values: [node] },
                  ],
                },
              ],
            },
          },
        },
      },
    ];
    const hosts = [host(server), host(worker)];
    const objects = [
      work({ volumes: volumes("data") }),
      ...bundle("data", worker),
    ];
    expect(schedulingPolicyViolations(objects, hosts)).toEqual([]);
    expect(
      schedulingPolicyViolations([work({ volumes: volumes("data") })], hosts)
    ).toContain(
      `${workKey}: placement does not exclude unapproved host ${server}`
    );
    expect(
      analyzeClusterCapacity({ hosts, objects }).hostLoss[0]?.workloads[workKey]
        ?.outcome
    ).toBe("pinned-outage");
    expect(
      analyzeClusterCapacity({
        hosts,
        objects: [
          ...objects.slice(1),
          ...bundle("state", server),
          work({ volumes: volumes("data", "state") }),
        ],
      }).current.workloads[workKey]?.outcome
    ).toBe("pinned-outage");
    expect(
      analyzeClusterCapacity({
        hosts,
        objects: [work({ volumes: volumes("unbound") })],
      }).current.schedulability
    ).toBe("unknown");
  });

  it("honors selectors, OR/AND required affinity terms, field selectors, and exact tolerations", () => {
    const hosts = [
      host(server, 4, 4096, {
        labels: { [hostname]: server, generation: "4" },
        taints: [{ key: "dedicated", value: "platform", effect: "NoSchedule" }],
      }),
      host(worker),
    ];
    const objects = [
      deployment("console", 1, undefined, {
        nodeSelector: { [hostname]: server },
        affinity: {
          nodeAffinity: {
            requiredDuringSchedulingIgnoredDuringExecution: {
              nodeSelectorTerms: [
                {
                  matchExpressions: [
                    { key: "generation", operator: "Gt", values: ["5"] },
                  ],
                },
                {
                  matchExpressions: [
                    { key: "generation", operator: "Gt", values: ["3"] },
                  ],
                  matchFields: [
                    { key: "metadata.name", operator: "In", values: [server] },
                  ],
                },
              ],
            },
          },
        },
        tolerations: [
          { key: "dedicated", value: "platform", effect: "NoSchedule" },
        ],
      }),
    ];
    const report = analyzeClusterCapacity({ hosts, objects });
    expect(report.current.placement).toMatchObject({
      replicas: [{ hostId: server }],
    });
    expect(report.hostLoss[1]?.schedulability).toBe("does-not-fit");
  });

  it("accounts for daemon, system and interactive reservations once per node", () => {
    const daemonKey = "agents/DaemonSet/monitor";
    const base = host(server);
    const objects = [
      deployment("console", 1),
      deployment(
        "monitor",
        1,
        { cpu: "500m", memory: "100" },
        {},
        "agents",
        "DaemonSet"
      ),
    ];
    const policy = {
      ...homelabSchedulingPolicy,
      workloads: {
        ...homelabSchedulingPolicy.workloads,
        [daemonKey]: discretionaryCompute,
      },
    };
    const report = analyzeClusterCapacity({
      hosts: [
        {
          ...base,
          reservations: {
            systemOutsideAllocatable: { cpu: 200 },
            interactiveSpare: { cpu: 300 },
            otherPodRequests: { cpu: 100 },
          },
        },
      ],
      objects,
      policy,
    });
    expect(report.current.placement).toMatchObject({
      replicas: [{ workload: consoleKey }],
      remainingByHost: { [server]: { cpu: 1900, memory: 2972 } },
    });
  });

  it("excludes hosts already overcommitted by a daemon in an unrequested resource", () => {
    const objects = [
      deployment("console", 1, { cpu: "1", memory: "0" }),
      deployment(
        "monitor",
        1,
        { cpu: "0", memory: "100" },
        {
          nodeSelector: { [hostname]: server },
        },
        "agents",
        "DaemonSet"
      ),
    ];
    const fullHost = host(server, 4, 99);
    const report = analyzeClusterCapacity({
      hosts: [fullHost, host(worker)],
      objects,
    });
    expect(report.current.placement).toMatchObject({
      replicas: [{ hostId: worker }],
    });
    expect(
      report.hostLoss.find((loss) => loss.excludedHostId === worker)
        ?.schedulability
    ).toBe("does-not-fit");
  });

  it("uses effective init/sidecar peak requests plus pod overhead and limits-only defaults", () => {
    const request = (cpu: string, memory: string) => ({
      resources: { requests: { cpu, memory } },
    });
    expect(
      effectivePodRequests({
        containers: [
          request("500m", "1Ki"),
          { resources: { limits: { "nvidia.com/gpu": "1" } } },
        ],
        initContainers: [
          request("1600m", "100"),
          { ...request("200m", "512"), restartPolicy: "Always" },
          request("1500m", "100"),
          { ...request("100m", "100"), restartPolicy: "Always" },
        ],
        overhead: { cpu: "50m", memory: "10" },
      })
    ).toStrictEqual({ cpu: 1750, memory: 1646, "nvidia.com/gpu": 1 });
    expect(effectivePodRequests({})).toBeNull();
    expect(
      effectivePodRequests({ containers: [request("bogus", "10")] })
    ).toBeNull();
  });

  it("fits extended and ephemeral requests, but does not count a GPU without its plugin", () => {
    const base = host(worker);
    const gpu = { installed: true, pluginReady: true, allocatableDevices: 1 };
    const gpuHost = {
      ...base,
      observed: base.observed && { ...base.observed, gpu },
    };
    const objects = [
      deployment("chat-model", 1, undefined, {
        containers: [
          {
            resources: {
              requests: { "nvidia.com/gpu": 1, "ephemeral-storage": 80 },
            },
          },
        ],
      }),
    ];
    expect(
      analyzeClusterCapacity({ hosts: [gpuHost], objects }).current.placement
    ).toMatchObject({
      remainingByHost: {
        [worker]: { "nvidia.com/gpu": 0, "ephemeral-storage": 20 },
      },
    });
    expect(
      analyzeClusterCapacity({ hosts: [base], objects }).current.schedulability
    ).toBe("does-not-fit");
    expect(
      analyzeClusterCapacity({
        hosts: [
          { ...gpuHost, additionalAllocatable: { "ephemeral-storage": 79 } },
        ],
        objects,
      }).current.schedulability
    ).toBe("does-not-fit");
  });

  it("keeps PDBs separate and marks missing evidence and exhausted search indeterminate", () => {
    const pdb = {
      apiVersion: "policy/v1",
      kind: "PodDisruptionBudget",
      metadata: { namespace: "agents", name: "console" },
      spec: {
        minAvailable: "100%",
        selector: { matchLabels: { app: "console" } },
      },
    };
    const base = analyzeClusterCapacity({
      hosts: [host(server)],
      objects: [deployment()],
    });
    const report = analyzeClusterCapacity({
      hosts: [host(server)],
      objects: [deployment(), pdb],
    });
    expect(report.current).toEqual(base.current);
    expect(report.disruptionBudgets).toEqual([
      {
        namespace: "agents",
        name: "console",
        minAvailable: "100%",
        policy: "voluntary-disruption-only",
      },
    ]);
    expect(
      analyzeClusterCapacity({
        hosts: [host(server, 4, 4096, { observed: null })],
        objects: [deployment()],
      }).current.placement
    ).toEqual({ kind: "indeterminate", reason: "missing-evidence" });
    expect(
      analyzeClusterCapacity({
        hosts: [host(server)],
        objects: [deployment()],
        searchLimit: 1,
      }).current.placement
    ).toEqual({ kind: "indeterminate", reason: "search-bound" });
    expect(
      analyzeClusterCapacity({ hosts: [], objects: [] }).current.placement
    ).toEqual({ kind: "witness", replicas: [], remainingByHost: {} });
  });
});

describe("homelab scheduling policy", () => {
  it("allows existing bounded node-health NoExecute tolerations, not broader Exists rules", () => {
    const tolerations = [
      "node.kubernetes.io/not-ready",
      "node.kubernetes.io/unreachable",
    ].map((key) => ({
      effect: "NoExecute",
      key,
      operator: "Exists",
      tolerationSeconds: 30,
    }));
    const objects = ["console", "console-actions", "knowledge-ingest"].map(
      (name) => deployment(name, 1, undefined, { tolerations })
    );
    expect(schedulingPolicyViolations(objects, [host(server)])).toEqual([]);
    for (const broad of [
      { effect: "NoExecute", operator: "Exists", tolerationSeconds: 30 },
      {
        effect: "NoSchedule",
        key: "node.kubernetes.io/not-ready",
        operator: "Exists",
      },
      {
        effect: "NoExecute",
        key: "node.kubernetes.io/unreachable",
        operator: "Exists",
      },
    ]) {
      expect(
        schedulingPolicyViolations(
          [deployment("console", 1, undefined, { tolerations: [broad] })],
          [host(server)]
        )
      ).toContain(`${consoleKey}: broad toleration`);
    }
  });

  it("rejects trust leakage, wildcard tolerations, desktop pods, and preempting batch", () => {
    const current = host(worker);
    const desktopCandidate = host(newcomer);
    const unapproved = {
      ...desktopCandidate,
      intent: {
        ...current.intent,
        id: newcomer,
        membership: "candidate" as const,
      },
    };
    expect(
      schedulingPolicyViolations(
        [
          work({
            tolerations: [{ operator: "Exists" }],
            priorityClassName: "homelab-platform",
          }),
          deployment("work-docker-vm", 1, undefined, {}, "work"),
        ],
        [current, unapproved]
      )
    ).toEqual(
      expect.arrayContaining([
        `${workKey}: placement does not exclude unapproved host ${newcomer}`,
        `${workKey}: broad toleration`,
        `${workKey}: preemption may displace active work`,
        "work/Deployment/work-docker-vm: desktop-only service must stay outside Kubernetes",
      ])
    );
    expect(
      schedulingPolicyViolations(
        [work({ nodeSelector: { [hostname]: worker } })],
        [current, unapproved]
      )
    ).toEqual([]);
  });

  it("prefers eligible new capacity for generic compute and requires explicit bounds and trust for isolated work", () => {
    const objects = [
      deployment(
        "batch",
        1,
        undefined,
        {
          containers: [
            {
              resources: {
                requests: { cpu: "1", memory: "1024" },
                limits: { cpu: "2", memory: "2048" },
              },
            },
          ],
        },
        "agents",
        "Job"
      ),
    ];
    const hosts = [host(worker), host(newcomer)];
    const policy = {
      ...homelabSchedulingPolicy,
      workloads: { "agents/Job/batch": discretionaryCompute },
    };
    expect(
      analyzeClusterCapacity({ hosts, objects, policy }).current.placement
    ).toMatchObject({ replicas: [{ hostId: newcomer }] });
    expect(schedulingPolicyViolations(objects, hosts, policy)).toEqual([]);
    const unbounded = deployment("batch", 1, undefined, {}, "agents", "Job");
    expect(schedulingPolicyViolations([unbounded], hosts, policy)).toContain(
      "agents/Job/batch: batch needs CPU/memory requests and limits, and bounded concurrency"
    );
    const isolated = {
      ...policy,
      workloads: { "agents/Job/batch": trustedIsolatedWorkBuilds },
    };
    expect(
      analyzeClusterCapacity({ hosts, objects, policy: isolated }).current
        .schedulability
    ).toBe("does-not-fit");
  });

  it("builds an opt-in soft-spread profile without changing source objects or replica counts", () => {
    const objects = [
      deployment(),
      deployment("console-actions", 1),
      deployment("knowledge-retrieval"),
      deployment("knowledge-ingest"),
      deployment("knowledge-embedder"),
      deployment("coredns", 1, undefined, {}, "kube-system"),
      work(),
    ];
    const original = structuredClone(objects);
    const profile = buildOptInSchedulingProfile(objects);
    expect(objects).toEqual(original);
    expect(profile).toHaveLength(6);
    expect(buildOptInSchedulingProfile(profile)).toEqual(profile);
    expect(podSchedulingViolations(profile)).toEqual([]);
    for (const [index, entry] of profile.entries()) {
      expect(entry["spec"]).toMatchObject({
        template: {
          spec: {
            affinity: {
              podAntiAffinity: {
                preferredDuringSchedulingIgnoredDuringExecution: [
                  { podAffinityTerm: { topologyKey: hostname }, weight: 100 },
                ],
              },
            },
            topologySpreadConstraints: [
              { topologyKey: hostname, whenUnsatisfiable: "ScheduleAnyway" },
            ],
          },
        },
      });
      expect(entry["spec"]).toMatchObject({
        replicas: index === 1 || index === 5 ? 1 : 2,
      });
    }
    expect(buildOptInSchedulingProfile([])).toEqual([]);
    expect(() =>
      buildOptInSchedulingProfile([{ ...deployment(), spec: {} }])
    ).toThrow("missing deployment selector");
  });
});
