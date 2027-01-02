import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { expect, it } from "@effect/vitest";
import { Process } from "@homelab/process";
import type { CommandSpec } from "@homelab/process/command";
import { Effect, Schema } from "effect";
import { build } from "esbuild";
import { afterAll, beforeAll } from "vitest";

import {
  projectFleet,
  projectLonghorn,
  projectQuorum,
} from "../src/maintenance-adapters.ts";
import { collectKubernetesEvidence } from "../src/maintenance-kube.ts";
import type { Evidence, Report } from "../src/maintenance-schema.ts";
import { ReportSchema } from "../src/maintenance-schema.ts";
import { assessMaintenance } from "../src/maintenance.ts";
import {
  healthyEvidence,
  now,
  observedAt,
  optionalWorkerEvidence,
  standaloneEvidence,
} from "./maintenance-fixture.ts";

const base = healthyEvidence();
const assess = (evidence: Evidence, at = now) =>
  assessMaintenance(evidence, {
    now: at,
    phase: evidence.phase,
    target: evidence.target,
  });
const codes = (report: Report) => report.findings.map(({ code }) => code);

it("blocks the sole control plane and passes three healthy voters despite an offline optional host", () => {
  expect(assess(standaloneEvidence())).toMatchObject({ verdict: "unsafe" });
  expect(codes(assess(standaloneEvidence()))).toContain("SOLE_CONTROL_PLANE");
  expect(assess(base)).toMatchObject({ findings: [], verdict: "safe" });
});

it("counts actual remaining etcd health even when Kubernetes reachability looks good", () => {
  const quorum = {
    ...base.quorum,
    members: base.quorum.members.map((member) =>
      member.id === "test-server-b" ? { ...member, healthy: false } : member
    ),
  };
  const report = assess({ ...base, quorum });
  expect(report.verdict).toBe("unsafe");
  expect(codes(report)).toContain("QUORUM_LOSS");
  expect(
    assess({
      ...base,
      quorum: {
        ...quorum,
        members: quorum.members.map((member) =>
          member.id === "test-server-b"
            ? { ...member, healthy: "unknown" }
            : member
        ),
      },
    }).verdict
  ).toBe("unknown");
});

it("requires a placement result accounting for failed hosts and rejects insufficient surviving capacity", () => {
  expect(
    codes(
      assess({
        ...base,
        placement: { ...base.placement, excludedHosts: [base.target] },
      })
    )
  ).toContain("PLACEMENT_SCOPE");
  const report = assess({
    ...base,
    placement: { ...base.placement, status: "insufficient" },
  });
  expect(report.verdict).toBe("unsafe");
  expect(codes(report)).toContain("PLACEMENT_INSUFFICIENT");
});

it("only projects enrolled fleet observations, verified membership, and the reviewed Longhorn volume set", () => {
  const fleet = projectFleet(base.fleet.hosts, [
    ...base.fleet.hosts.map(({ id, reachable }) => ({
      id,
      observed: {
        observedAt:
          id === "test-server-b" ? "2026-01-01T00:01:01Z" : observedAt,
        reachable,
      },
    })),
    { id: "pending-candidate", observed: null },
  ]);
  expect(fleet?.hosts).toHaveLength(4);
  expect(assess(fleet ? { ...base, fleet } : base).verdict).toBe("unknown");
  expect(projectFleet(base.fleet.hosts, [])).toBeUndefined();

  const members = base.quorum.members.map(({ id, healthy, started }) => ({
    id,
    healthy,
    started,
    learner: id === "test-server-c",
  }));
  expect(
    projectQuorum("embedded-etcd", {
      collectedAt: observedAt,
      etcdMembers: members,
    })?.members[2]?.voter
  ).toBe(false);
  expect(
    projectQuorum("embedded-etcd", {
      collectedAt: observedAt,
      etcdMembers: "unknown",
    })
  ).toBeUndefined();

  const { longhorn } = base.storage;
  expect(projectLonghorn(longhorn, [{ gate: "clear" }])).toEqual(longhorn);
  expect(projectLonghorn(longhorn, [])).toBe("unknown");
});

it("classifies an optional worker's pinned workload as intentional downtime, not unsafe", () => {
  const report = assess(optionalWorkerEvidence());
  expect(report.verdict).toBe("approval-required");
  expect(codes(report)).toEqual([
    "PLACEMENT_PINNED_OUTAGE",
    "SINGLETON_OUTAGE",
  ]);
});

it("blocks a zero PDB when it matches pods but not when it matches none", () => {
  const report = (matchedPodsOnTarget: number) =>
    assess({
      ...base,
      disruption: {
        observedAt,
        budgets: [{ disruptionsAllowed: 0, matchedPodsOnTarget }],
      },
    });
  expect(report(1).verdict).toBe("unsafe");
  expect(codes(report(1))).toContain("PDB_BLOCKS_DRAIN");
  expect(report(0).verdict).toBe("safe");
});

it.each([
  [{ localWriters: 1 }, "LOCAL_PV_WRITERS"],
  [{ rwoNodeLocks: 1 }, "RWO_NODE_LOCKS"],
  [{ backupsOrRestores: 1 }, "BACKUP_OR_RESTORE"],
  [{ databaseFailover: "unsafe" }, "DATABASE_UNSAFE"],
  [
    {
      longhorn: {
        placeNow: "yes",
        rebuildAfterHostLoss: "yes",
        volumes: [{ gate: "fencing-required" }],
      },
    },
    "LONGHORN_VOLUME_UNSAFE",
  ],
  [
    {
      longhorn: {
        placeNow: "yes",
        rebuildAfterHostLoss: "yes",
        volumes: [{ gate: "data-loss-risk" }],
      },
    },
    "LONGHORN_VOLUME_UNSAFE",
  ],
] as const)("blocks each storage hazard %j", (storage, code) => {
  const report = assess({ ...base, storage: { ...base.storage, ...storage } });
  expect(report.verdict).toBe("unsafe");
  expect(codes(report)).toContain(code);
});

it("treats unresolved Longhorn and database evidence as unknown", () => {
  const report = assess({
    ...base,
    storage: {
      ...base.storage,
      databaseFailover: "unknown",
      longhorn: { ...base.storage.longhorn, rebuildAfterHostLoss: "blocked" },
    },
  });
  expect(report.verdict).toBe("unknown");
  expect(codes(report)).toEqual(["DATABASE_UNKNOWN", "LONGHORN_UNKNOWN"]);
});

it.each([
  [{ activeCriticalSessions: 1 }, "ACTIVE_CRITICAL_SESSIONS"],
  [{ activeWorkerLeases: 1 }, "ACTIVE_WORKER_LEASES"],
  [{ targetMaintenance: "interrupted" }, "MAINTENANCE_INTERRUPTED"],
  [{ otherMaintenance: 1 }, "PEER_MAINTENANCE"],
] as const)("blocks active or interrupted operations %j", (operation, code) => {
  const report = assess({
    ...base,
    operations: { ...base.operations, ...operation },
  });
  expect(report.verdict).toBe("unsafe");
  expect(codes(report)).toContain(code);
});

it("does not turn hung, stale, future, or missing probes into safety", () => {
  for (const route of [
    { observedAt, status: "hung" },
    { observedAt: "2025-12-31T23:55:59Z", status: "green" },
    { observedAt: "2026-01-01T00:01:01Z", status: "green" },
  ] as const) {
    expect(assess({ ...base, probes: { ...base.probes, route } }).verdict).toBe(
      "unknown"
    );
  }
  expect(assess({ ...base, probes: { api: base.probes.api } }).verdict).toBe(
    "unknown"
  );
  expect(
    assess({
      ...base,
      probes: { ...base.probes, route: { observedAt, status: "failed" } },
    }).verdict
  ).toBe("unsafe");
  expect(assess(base, "2026-01-01T00:05:00Z").verdict).toBe("safe");
});

it("cannot use another target or phase's evidence, or pass with only an empty snapshot", () => {
  expect(
    assessMaintenance(base, { now, phase: "post-drain", target: base.target })
      .verdict
  ).toBe("unknown");
  expect(assess({ ...base, target: "test-server-b" }).verdict).toBe("unknown");
  expect(
    assess({ phase: base.phase, schemaVersion: "1", target: base.target })
      .verdict
  ).toBe("unknown");
});

it("requires a cordon, no residual workload pods, and green storage after drain", () => {
  const post = healthyEvidence("post-drain");
  expect(assess(post).verdict).toBe("safe");
  const blocked = assess({
    ...post,
    node: { ...post.node, cordoned: false, remainingWorkloadPods: 1 },
    storage: { ...post.storage, rebuilds: 1 },
  });
  expect(blocked.verdict).toBe("unsafe");
  expect(codes(blocked)).toEqual([
    "NODE_STATE",
    "DRAIN_INCOMPLETE",
    "STORAGE_REBUILD",
  ]);
});

it("requires Ready, uncordoned, recovered workloads and storage before return", () => {
  const returned = healthyEvidence("return-to-service");
  expect(assess(returned).verdict).toBe("safe");
  const blocked = assess({
    ...returned,
    node: { ...returned.node, cordoned: true, ready: false },
    storage: { ...returned.storage, rebuilds: 1 },
    workloads: { ...returned.workloads, recovered: false },
  });
  expect(blocked.verdict).toBe("unsafe");
  expect(codes(blocked)).toEqual([
    "NODE_STATE",
    "STORAGE_REBUILD",
    "WORKLOADS_NOT_RECOVERED",
  ]);
});

const cli = fileURLToPath(
  new URL("../src/maintenance-cli.ts", import.meta.url)
);
let bundleDir: string | undefined;
let bundle: string;
beforeAll(() => {
  bundleDir = mkdtempSync(path.join(tmpdir(), "maintenance-cli-bundle-"));
  bundle = path.join(bundleDir, "maintenance.mjs");
  return build({
    bundle: true,
    entryPoints: [cli],
    format: "esm",
    outfile: bundle,
    platform: "node",
    target: "node24",
  });
});
afterAll(() => {
  if (bundleDir !== undefined) {
    rmSync(bundleDir, { force: true, recursive: true });
  }
});

const runCli = (...args: readonly string[]) =>
  spawnSync(process.execPath, [bundle, ...args], {
    encoding: "utf-8",
    env: { ...process.env, KUBECONFIG: cli },
  });
const optionsFor = ({ phase, target }: Evidence) => [
  "--target",
  target,
  "--phase",
  phase,
  "--now",
  now,
];

it.each([
  [
    standaloneEvidence(),
    3,
    "pre-drain: unsafe (test-server-a at 2026-01-01T00:01:00Z)",
  ],
  [base, 0, "pre-drain: safe (test-server-a at 2026-01-01T00:01:00Z)"],
  [
    optionalWorkerEvidence(),
    4,
    "pre-drain: approval-required (test-optional at 2026-01-01T00:01:00Z)",
  ],
  [
    healthyEvidence("post-drain"),
    0,
    "post-drain: safe (test-server-a at 2026-01-01T00:01:00Z)",
  ],
  [
    healthyEvidence("return-to-service"),
    0,
    "return-to-service: safe (test-server-a at 2026-01-01T00:01:00Z)",
  ],
  [
    { ...base, probes: {} },
    5,
    "pre-drain: unknown (test-server-a at 2026-01-01T00:01:00Z)",
  ],
] as const)(
  "replays synthetic assessment %# in human and JSON formats",
  (evidence, exit, firstLine) => {
    const temp = mkdtempSync(path.join(tmpdir(), "maintenance-cli-"));
    try {
      const input = path.join(temp, "evidence.json");
      writeFileSync(input, JSON.stringify(evidence));
      const args = [...optionsFor(evidence), "--evidence", input];
      const human = runCli(...args);
      expect(human.stderr).toBe("");
      expect(human.status).toBe(exit);
      expect(human.stdout.split("\n")[0]).toBe(firstLine);
      const json = runCli(...args, "--format", "json");
      expect(json.stderr).toBe("");
      expect(json.status).toBe(exit);
      const report = Schema.decodeSync(Schema.fromJsonString(ReportSchema))(
        json.stdout
      );
      expect(report).toEqual(assess(evidence));
    } finally {
      rmSync(temp, { force: true, recursive: true });
    }
  }
);

it("never accepts or echoes private session fields, and reports only fixed safety reasons", (t) => {
  const temp = mkdtempSync(path.join(tmpdir(), "maintenance-privacy-"));
  t.onTestFinished(() => rmSync(temp, { force: true, recursive: true }));
  const input = path.join(temp, "evidence.json");
  const privateText = "private synthetic session text";
  const operations = {
    ...base.operations,
    activeCriticalSessions: 1,
    activeWorkerLeases: 1,
  };
  const args = [...optionsFor(base), "--evidence", input];
  for (const format of ["json", "human"]) {
    writeFileSync(input, JSON.stringify({ ...base, operations }));
    const report = runCli(...args, "--format", format);
    expect(report.status).toBe(3);
    expect(report.stdout).toContain("ACTIVE_CRITICAL_SESSIONS");
    expect(report.stdout).toContain("ACTIVE_WORKER_LEASES");
    expect(report.stdout).not.toContain(privateText);
    writeFileSync(
      input,
      JSON.stringify({
        ...base,
        operations: { ...operations, contents: privateText },
      })
    );
    const rejected = runCli(...args, "--format", format);
    expect(rejected.status).toBe(1);
    expect(rejected.stdout).toBe("");
    expect(rejected.stderr).not.toContain(privateText);
  }
  writeFileSync(input, "{");
  expect(runCli(...args).status).toBe(1);
});

it("resolves relative input paths from the npm caller's INIT_CWD", (t) => {
  const caller = mkdtempSync(path.join(tmpdir(), "maintenance-caller-"));
  t.onTestFinished(() => rmSync(caller, { force: true, recursive: true }));
  const file = "evidence.json";
  writeFileSync(path.join(caller, file), JSON.stringify(base));
  const result = spawnSync(
    process.execPath,
    [cli, ...optionsFor(base), "--evidence", file, "--format", "json"],
    {
      cwd: path.dirname(cli),
      encoding: "utf-8",
      env: { ...process.env, INIT_CWD: caller },
    }
  );
  expect(result.stderr).toBe("");
  expect(result.status).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({ verdict: "safe" });
});

it("validates explicit target, source, kubeconfig file, and age without using KUBECONFIG fallback", () => {
  for (const args of [
    optionsFor(base),
    [...optionsFor(base), "--kubeconfig", `${cli}/missing`],
    [...optionsFor(base), "--kubeconfig", path.dirname(cli)],
    [...optionsFor(base), "--kubeconfig", cli, "--evidence", cli],
    ["--phase", base.phase, "--evidence", cli],
    ["--target", "--wrong", "--phase", base.phase, "--evidence", cli],
    [...optionsFor(base), "--evidence", cli, "--max-age-seconds", "0"],
  ]) {
    const result = runCli(...args);
    expect(result.status).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).not.toContain(cli);
  }
}, 15_000);

it.effect("exempts only unready pods from AlwaysAllow disruption budgets", () =>
  Effect.gen(function* readUnhealthyPodPolicy() {
    const pod = (name: string, status: string) => ({
      metadata: { labels: { app: name }, namespace: "canary" },
      status: { conditions: [{ status, type: "Ready" }], phase: "Running" },
    });
    const budget = (name: string, policy: string) => ({
      metadata: { generation: 1, namespace: "canary" },
      spec: {
        selector: { matchLabels: { app: name } },
        unhealthyPodEvictionPolicy: policy,
      },
      status: { disruptionsAllowed: 0, observedGeneration: 1 },
    });
    const fixtures = new Map<string, readonly unknown[]>([
      ["nodes", [{ metadata: { name: base.target }, spec: {} }]],
      ["pods", [pod("ready", "True"), pod("unready", "False")]],
      [
        "poddisruptionbudgets.v1.policy",
        [
          budget("unready", "AlwaysAllow"),
          budget("ready", "AlwaysAllow"),
          budget("unready", "IfHealthyBudget"),
        ],
      ],
    ]);
    const evidence = yield* collectKubernetesEvidence(
      "explicit-fixture",
      base.target,
      base.phase,
      observedAt
    ).pipe(
      Effect.provideService(Process, {
        run: ({ args, command }) =>
          Effect.succeed({
            command,
            exitCode: 0,
            stderr: "",
            stdout: JSON.stringify({ items: fixtures.get(args[4] ?? "") }),
          }),
      })
    );
    expect(evidence.disruption?.budgets).toEqual([
      { disruptionsAllowed: 0, matchedPodsOnTarget: 0 },
      { disruptionsAllowed: 0, matchedPodsOnTarget: 1 },
      { disruptionsAllowed: 0, matchedPodsOnTarget: 1 },
    ]);
    expect(evidence.node?.remainingWorkloadPods).toBe(2);
  })
);

it.effect(
  "reads only scoped Kubernetes resources, respects PDB namespaces and controller generation, and fails closed on incomplete evidence",
  () =>
    Effect.gen(function* readFixture() {
      const calls: CommandSpec[] = [];
      const pod = {
        metadata: {
          labels: { app: "example", color: "blue" },
          namespace: "canary",
        },
      };
      const budget = {
        metadata: { generation: 2, namespace: "canary" },
        spec: {
          selector: {
            matchExpressions: [
              { key: "color", operator: "In", values: ["blue"] },
            ],
            matchLabels: { app: "example" },
          },
        },
        status: { disruptionsAllowed: 0, observedGeneration: 2 },
      };
      const fixtures = new Map<string, readonly unknown[]>([
        [
          "nodes",
          [
            {
              metadata: { name: base.target },
              spec: {},
              status: { conditions: [{ status: "True", type: "Ready" }] },
            },
          ],
        ],
        [
          "pods",
          [
            pod,
            {
              metadata: {
                ...pod.metadata,
                ownerReferences: [{ controller: true, kind: "DaemonSet" }],
              },
            },
          ],
        ],
        [
          "poddisruptionbudgets.v1.policy",
          [
            budget,
            { ...budget, metadata: { ...budget.metadata, namespace: "other" } },
            { ...budget, status: { ...budget.status, observedGeneration: 1 } },
          ],
        ],
      ]);
      const report = yield* collectKubernetesEvidence(
        "explicit-fixture",
        base.target,
        base.phase,
        observedAt
      ).pipe(
        Effect.provideService(Process, {
          run: (spec) => {
            calls.push(spec);
            return Effect.succeed({
              command: spec.command,
              exitCode: 0,
              stderr: "",
              stdout: JSON.stringify({
                items: fixtures.get(spec.args[4] ?? ""),
              }),
            });
          },
        })
      );
      expect(calls).toHaveLength(3);
      for (const call of calls) {
        expect(call.command).toBe("kubectl");
        expect(call.args.slice(0, 4)).toEqual([
          "--kubeconfig",
          "explicit-fixture",
          "--request-timeout=5s",
          "get",
        ]);
      }
      expect(calls.find(({ args }) => args[4] === "pods")?.args).toContain(
        `spec.nodeName=${base.target}`
      );
      expect(report.disruption?.budgets).toEqual([
        { disruptionsAllowed: 0, matchedPodsOnTarget: 1 },
        { disruptionsAllowed: 0, matchedPodsOnTarget: 0 },
        { disruptionsAllowed: "unknown", matchedPodsOnTarget: 1 },
      ]);
      expect(assess(report).verdict).toBe("unsafe");
      const denied = yield* collectKubernetesEvidence(
        "explicit-fixture",
        base.target,
        base.phase,
        observedAt
      ).pipe(
        Effect.provideService(Process, {
          run: ({ command }) =>
            Effect.succeed({
              command,
              exitCode: 1,
              stderr: "private error",
              stdout: "",
            }),
        })
      );
      expect(assess(denied).verdict).toBe("unknown");
    })
);
