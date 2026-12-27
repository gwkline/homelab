import { readFileSync, readdirSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, expect, it } from "@effect/vitest";

import { runQuorumGate } from "../src/quorum-gate.ts";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const FIXTURES = path.resolve(import.meta.dirname, "../fixtures/quorum-gate");
const NOW = "2026-07-01T13:00:00Z";

const load = (name: string) =>
  JSON.parse(readFileSync(path.join(FIXTURES, name), "utf-8"));

type Fixture = ReturnType<typeof load>;
type Change = (fixture: Fixture) => void;

const write = (value: unknown, name = "input.json") => {
  const file = path.join(mkdtempSync(path.join(tmpdir(), "gate-")), name);
  writeFileSync(file, JSON.stringify(value));
  return file;
};

const run = (
  change: Change = () => {},
  {
    command = "preflight",
    nodeConfig = path.join(FIXTURES, "node-ha.yaml"),
  } = {}
) => {
  const fixture = load("healthy-three.json");
  change(fixture);
  const outcome = runQuorumGate(
    [
      command,
      "--fixture",
      write(fixture),
      "--node-config",
      nodeConfig,
      "--now",
      NOW,
      "--format",
      "json",
    ],
    ROOT
  );
  return {
    exitCode: outcome.exitCode,
    report: JSON.parse(outcome.stdout.join("\n")),
    text: outcome.stdout.join("\n"),
  };
};

const codes = (report: { reasons: { code: string }[] }) =>
  report.reasons.map((reason) => reason.code);

const notInstalled = ({ observed }: Fixture, from: number) => {
  for (const host of observed.hosts.slice(from)) {
    host.k3s.role = "none";
  }
};

const sqliteFirst: Change = (fixture) => {
  const { evidence } = fixture;
  notInstalled(fixture, 1);
  evidence.servers = evidence.servers.slice(0, 1);
  evidence.servers[0].datastore = {
    etcdMemberDirectory: "absent",
    externalEndpoint: "unset",
    sqliteStateDb: "present",
  };
  evidence.etcdMembers = [];
};

const joined =
  (count: number): Change =>
  (fixture) => {
    const { evidence } = fixture;
    notInstalled(fixture, count);
    evidence.servers = evidence.servers.slice(0, count);
    evidence.etcdMembers = evidence.etcdMembers.slice(0, count);
    evidence.network.apiEndpoints = evidence.network.apiEndpoints.slice(
      0,
      count
    );
  };

const unhealthy =
  (...indexes: number[]): Change =>
  ({ evidence }) => {
    for (const index of indexes) {
      evidence.etcdMembers[index].healthy = false;
    }
  };

interface Case {
  readonly name: string;
  readonly command?: string;
  readonly change: Change;
  readonly phase: string;
  readonly path: string;
  readonly reasons: readonly string[];
}

const cases: readonly Case[] = [
  {
    change: () => {},
    name: "healthy three",
    path: "operate-three-servers",
    phase: "ha-verified",
    reasons: [],
  },
  {
    change: sqliteFirst,
    name: "SQLite first server, both new servers prepared",
    path: "prepare-both-then-migrate",
    phase: "standalone-sqlite",
    reasons: [],
  },
  {
    change: joined(1),
    name: "first etcd member",
    path: "prepare-both-then-migrate",
    phase: "single-etcd-member",
    reasons: [],
  },
  {
    change: joined(2),
    name: "second member joined",
    path: "continue-transition",
    phase: "two-member-interim",
    reasons: [],
  },
  {
    change: (fixture) => {
      sqliteFirst(fixture);
      fixture.inventory.hosts = fixture.inventory.hosts.slice(0, 1);
      fixture.observed.hosts = fixture.observed.hosts.slice(0, 1);
    },
    name: "new nodes not yet present",
    path: "retain-single-server",
    phase: "standalone-sqlite",
    reasons: ["SERVER_SET_UNSUPPORTED"],
  },
  {
    change: (fixture) => {
      sqliteFirst(fixture);
      fixture.inventory.hosts[2].availability = "intermittent";
    },
    name: "intermittent desktop stays a worker",
    path: "retain-single-server",
    phase: "standalone-sqlite",
    reasons: ["CANDIDATE_NOT_ALWAYS_ON"],
  },
  {
    change: (fixture) => {
      sqliteFirst(fixture);
      fixture.evidence.hardware[0].walFsyncP99Ms = 25;
    },
    name: "slow disk",
    path: "retain-single-server",
    phase: "standalone-sqlite",
    reasons: ["HARDWARE_UNVERIFIED"],
  },
  {
    change: ({ evidence }) => {
      evidence.servers[1].config.clusterCidr = "10.50.0.0/16";
    },
    name: "unsupported config",
    path: "operate-three-servers",
    phase: "three-members-unverified",
    reasons: ["SERVER_CONFIG_MISMATCH", "SERVER_CONFIG_UNSUPPORTED"],
  },
  {
    change: (fixture) => {
      joined(1)(fixture);
      fixture.evidence.join.failed = ["server-2"];
    },
    name: "one failed join",
    path: "prepare-both-then-migrate",
    phase: "single-etcd-member",
    reasons: ["FAILED_JOIN"],
  },
  {
    change: ({ evidence }) => {
      evidence.etcdMembers = evidence.etcdMembers.slice(0, 2);
      evidence.network.apiEndpoints = evidence.network.apiEndpoints.slice(0, 2);
    },
    name: "installed server missing from membership",
    path: "continue-transition",
    phase: "two-member-interim",
    reasons: ["FAILED_JOIN"],
  },
  {
    change: (fixture) => {
      joined(1)(fixture);
      fixture.evidence.join.inProgress = ["server-2", "server-3"];
    },
    name: "concurrent joins",
    path: "prepare-both-then-migrate",
    phase: "single-etcd-member",
    reasons: ["CONCURRENT_JOINS", "JOIN_IN_PROGRESS"],
  },
  {
    change: (fixture) => {
      joined(2)(fixture);
      fixture.evidence.etcdMembers[1].learner = true;
    },
    name: "learner is not a voter",
    path: "prepare-both-then-migrate",
    phase: "single-etcd-member",
    reasons: ["API_ENDPOINTS_UNEXPECTED", "LEARNER_PRESENT"],
  },
  {
    change: ({ evidence }) => {
      evidence.recovery.backup.takenAt = "2026-06-01T12:00:00Z";
    },
    name: "stale backup",
    path: "operate-three-servers",
    phase: "three-members-unverified",
    reasons: ["BACKUP_STALE"],
  },
  {
    change: unhealthy(2),
    name: "one of three down",
    path: "restore-quorum",
    phase: "degraded-quorum",
    reasons: ["MEMBER_UNHEALTHY"],
  },
  {
    change: unhealthy(1, 2),
    name: "partial quorum",
    path: "restore-quorum",
    phase: "quorum-lost",
    reasons: ["MEMBER_UNHEALTHY", "MEMBER_UNHEALTHY"],
  },
  {
    change: (fixture) => {
      joined(2)(fixture);
      unhealthy(1)(fixture);
    },
    name: "one of two down",
    path: "restore-quorum",
    phase: "quorum-lost",
    reasons: ["MEMBER_UNHEALTHY"],
  },
  {
    change: ({ evidence }) => {
      evidence.network.vipReadyz = "failed";
    },
    name: "failed VIP",
    command: "postflight",
    path: "operate-three-servers",
    phase: "three-members-unverified",
    reasons: ["VIP_NOT_SERVING"],
  },
  {
    change: ({ evidence }) => {
      evidence.dns = { readyNodes: 1, readyReplicas: 1 };
    },
    name: "one DNS pod",
    command: "postflight",
    path: "operate-three-servers",
    phase: "three-members-unverified",
    reasons: ["DNS_NOT_HA"],
  },
  {
    change: ({ evidence }) => {
      evidence.servers[0].datastore.sqliteStateDb = "present";
    },
    name: "contradictory datastore",
    path: "hold",
    phase: "evidence-blocked",
    reasons: ["DATASTORE_UNKNOWN"],
  },
  {
    change: ({ evidence }) => {
      evidence.servers[0].access = "inaccessible";
    },
    name: "inaccessible first server",
    path: "hold",
    phase: "evidence-blocked",
    reasons: ["DATASTORE_UNKNOWN", "EVIDENCE_INACCESSIBLE"],
  },
  {
    change: ({ evidence }) => {
      evidence.servers[0].datastore.externalEndpoint = "set";
    },
    name: "external datastore",
    path: "hold",
    phase: "unsupported",
    reasons: ["DATASTORE_EXTERNAL"],
  },
  {
    change: ({ evidence }) => {
      evidence.etcdMembers = "unknown";
    },
    name: "unreadable membership",
    path: "hold",
    phase: "evidence-blocked",
    reasons: ["MEMBERS_UNKNOWN"],
  },
  {
    change: ({ evidence }) => {
      evidence.servers[1].tlsSans = [];
      evidence.network.appliedPolicyCidrs = [["192.0.2.0/24"]];
      evidence.network.vipHolders = ["server-1", "server-2"];
      evidence.remoteFallback.offLan = false;
    },
    name: "missing SAN, broad policy, split VIP and LAN-only fallback",
    command: "postflight",
    path: "operate-three-servers",
    phase: "three-members-unverified",
    reasons: [
      "API_POLICY_NOT_NARROW",
      "REMOTE_FALLBACK_UNVERIFIED",
      "SAN_MISSING",
      "VIP_NOT_SERVING",
    ],
  },
];

describe("quorum gate", () => {
  it.each(cases)(
    "$name",
    ({ change, command, path: route, phase, reasons }) => {
      const { report } = run(change, { command });
      expect(report.phase).toBe(phase);
      expect(report.path).toBe(route);
      for (const code of reasons) {
        expect(codes(report)).toContain(code);
      }
      if (reasons.length === 0) {
        expect(report.reasons).toStrictEqual([]);
      }
      expect(report.status).toBe(reasons.length === 0 ? "ready" : "blocked");
      expect(report.nextStep).not.toBe("");
      expect(report.forbiddenActions.length).toBeGreaterThan(0);
    }
  );

  it("passes postflight only when HA is verified", () => {
    expect(run(undefined, { command: "postflight" }).exitCode).toBe(0);
    expect(run(joined(1), { command: "postflight" }).exitCode).toBe(3);
    expect(run(joined(1)).exitCode).toBe(0);
    expect(run(unhealthy(1, 2)).exitCode).toBe(3);
  });

  it("accepts repeated addresses for standalone but blocks HA on them", () => {
    const { report } = run(sqliteFirst, {
      nodeConfig: path.join(FIXTURES, "node-standalone.yaml"),
    });
    expect(codes(report)).toContain("PLACEHOLDER_ADDRESSES");
    expect(report.status).toBe("blocked");
  });

  it("gives the same redacted report for the same inputs", () => {
    const first = run(unhealthy(2));
    expect(run(unhealthy(2)).text).toBe(first.text);
    expect(first.text).not.toMatch(/192\.0\.2\.|identity-|cluster-ca/u);
  });

  it("keeps one server while hardware has not arrived, despite repeated addresses", () => {
    const outcome = runQuorumGate(
      [
        "preflight",
        "--fixture",
        path.join(FIXTURES, "standalone-baseline.json"),
        "--node-config",
        path.join(FIXTURES, "node-standalone.yaml"),
        "--now",
        NOW,
      ],
      ROOT
    );
    expect(outcome.exitCode).toBe(3);
    expect(outcome.stdout[0]).toBe(
      "Phase: standalone-sqlite | blocked | path: retain-single-server"
    );
    expect(outcome.stdout.join("\n")).toContain("PLACEHOLDER_ADDRESSES");
  });

  it("accepts fleet inventory files with fields it does not use", () => {
    const { inventory, observed, evidence } = load("healthy-three.json");
    inventory.hosts[0].pinnedExceptions = ["nas"];
    observed.hosts[0].gpu = { installed: false };
    const outcome = runQuorumGate(
      [
        "postflight",
        "--inventory",
        write(inventory),
        "--observed",
        write(observed),
        "--evidence",
        write(evidence),
        "--node-config",
        path.join(FIXTURES, "node-ha.yaml"),
        "--now",
        NOW,
      ],
      ROOT
    );
    expect(outcome.exitCode).toBe(0);
  });

  it("rejects secrets added to evidence without echoing them", () => {
    const fixture = load("healthy-three.json");
    fixture.evidence.servers[0].token = "synthetic-token-value";
    const outcome = runQuorumGate(
      ["preflight", "--fixture", write(fixture)],
      ROOT
    );
    expect(outcome.exitCode).toBe(1);
    expect(outcome.stderr.join("\n")).not.toContain("synthetic-token-value");
    expect(runQuorumGate(["apply"], ROOT).exitCode).toBe(2);
  });

  it("names the homelab kubeconfig on verified-cluster checks", () => {
    for (const check of run().report.operatorChecks) {
      expect(check).toContain("KUBECONFIG=~/kubeconfig-homelab ");
    }
  });

  it("names the homelab kubeconfig on unverified-cluster checks", () => {
    const { report } = run(({ evidence }) => {
      evidence.network.vipReadyz = "failed";
    });
    expect(report.phase).toBe("three-members-unverified");
    for (const check of report.operatorChecks) {
      if (check.includes("kubectl")) {
        expect(check).toContain("KUBECONFIG=~/kubeconfig-homelab kubectl");
      }
    }
  });

  it("lets preflight proceed to the post-join steps that postflight verifies", () => {
    const beforeDrill: Change = ({ evidence }) => {
      evidence.network.failoverTest = "untested";
      evidence.network.vipHolders = "unknown";
      evidence.dns = "unknown";
    };
    const preflight = run(beforeDrill);
    expect(preflight.exitCode).toBe(0);
    expect(preflight.report.phase).toBe("three-members-unverified");
    expect(
      preflight.report.warnings.map((item: { code: string }) => item.code)
    ).toStrictEqual(["VIP_NOT_SERVING", "FAILOVER_UNTESTED", "DNS_NOT_HA"]);
    const postflight = run(beforeDrill, { command: "postflight" });
    expect(postflight.exitCode).toBe(3);
    expect(codes(postflight.report)).toStrictEqual([
      "DNS_NOT_HA",
      "FAILOVER_UNTESTED",
      "VIP_NOT_SERVING",
    ]);
  });

  it("checks every API egress policy on its own", () => {
    const { report } = run(({ evidence }) => {
      evidence.network.appliedPolicyCidrs[1] = [
        "10.43.0.1/32",
        "192.0.2.11/32",
      ];
    });
    expect(codes(report)).toStrictEqual(["API_POLICY_NOT_NARROW"]);
    const none = run(({ evidence }) => {
      evidence.network.appliedPolicyCidrs = [];
    });
    expect(codes(none.report)).toStrictEqual(["API_POLICY_NOT_NARROW"]);
  });

  it.each([
    ["disableCloudController", true],
    ["disableHelmController", true],
    ["egressSelectorMode", "disabled"],
    ["embeddedRegistry", true],
  ])("blocks joins when the first server changes %s", (key, value) => {
    const { report } = run((fixture) => {
      joined(1)(fixture);
      fixture.evidence.servers[0].config[key] = value;
    });
    expect(codes(report)).toContain("SERVER_CONFIG_UNSUPPORTED");
    expect(report.status).toBe("blocked");
  });

  it("treats a candidate already running a k3s server as a failed join", () => {
    for (const stage of [sqliteFirst, joined(1)]) {
      const { report } = run((fixture) => {
        stage(fixture);
        fixture.observed.hosts[1].k3s.role = "server";
      });
      expect(report.reasons).toContainEqual(
        expect.objectContaining({ code: "FAILED_JOIN", hostId: "server-2" })
      );
    }
  });

  it.each([
    ["SQLite", sqliteFirst],
    ["one voter", joined(1)],
    ["two voters", joined(2)],
  ])("explains a blocked postflight on %s", (_, stage) => {
    const { exitCode, report } = run(stage, { command: "postflight" });
    expect(exitCode).toBe(3);
    expect(report.status).toBe("blocked");
    expect(codes(report)).toStrictEqual(["TRANSITION_INCOMPLETE"]);
    expect(report.nextStep).toBe(run(stage).report.nextStep);
  });

  it("cannot spawn processes, write files or reach the network", () => {
    const source = path.resolve(import.meta.dirname, "../src");
    for (const file of readdirSync(source).filter((name) =>
      name.startsWith("quorum-gate")
    )) {
      expect(readFileSync(path.join(source, file), "utf-8")).not.toMatch(
        /child_process|HostExec|Process|writeFile|fetch\(|\.\/bootstrap/u
      );
    }
  });
});
