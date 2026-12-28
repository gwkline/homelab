import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import nodePath from "node:path";
import { fileURLToPath } from "node:url";

import { FleetOnboardingPlan, FleetReport } from "@homelab/domain/fleet";
import { Schema } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import { runFleet } from "../src/fleet.ts";
import { K3S_VERSION } from "../src/versions.ts";

const now = "2026-07-01T13:00:00Z";
const fixtures = new URL("../fixtures/fleet/", import.meta.url);
const pathFor = (name: string) =>
  fileURLToPath(new URL(`${name}.json`, fixtures));
const baseline = "2-node-baseline";
const mixed = "3-node-mixed";
const opportunistic = "4-node-opportunistic";
const ha = "4-node-ha-qualified";
const settings = ["--now", now, "--format", "json"];
const outputOptions = { onExcessProperty: "error" } as const;
const decodeReport = Schema.decodeUnknownSync(FleetReport, outputOptions);
const decodePlan = Schema.decodeUnknownSync(FleetOnboardingPlan, outputOptions);

const output = (args: readonly string[]) => {
  const result = runFleet(args);
  expect(result.exitCode).toBe(0);
  expect(result.stderr).toEqual([]);
  return result.stdout.join("\n");
};

const inspect = (path: string, flags: readonly string[] = []) =>
  decodeReport(
    JSON.parse(output(["inspect", "--fixture", path, ...settings, ...flags]))
  );
const plan = (path: string) =>
  decodePlan(JSON.parse(output(["plan", "--fixture", path, ...settings])));

const fixtureInput = (name: string) =>
  JSON.parse(readFileSync(pathFor(name), "utf-8")) as {
    inventory: { schemaVersion: "1"; hosts: Record<string, unknown>[] };
    observed: { schemaVersion: "1"; hosts: Record<string, unknown>[] };
  };

const requiredHost = (host: Record<string, unknown> | undefined) => {
  if (host === undefined) {
    throw new Error("Missing fixture host");
  }
  return host;
};

const tempDirs: string[] = [];
const tempDir = () => {
  const dir = mkdtempSync(nodePath.join(tmpdir(), "fleet-test-"));
  tempDirs.push(dir);
  return dir;
};

const privateFixture = (fixture: unknown, filename = "fixture.json") => {
  const file = nodePath.join(tempDir(), filename);
  writeFileSync(file, JSON.stringify(fixture), { mode: 0o600 });
  return file;
};

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

describe("fleet profiles", () => {
  it("keeps the existing server and pinned offline worker unchanged", () => {
    const report = plan(pathFor(baseline));
    expect(report.quorum).toEqual({
      profile: "single-server-risk",
      targetVotingServers: 1,
      intendedServerIds: ["server-1"],
    });
    expect(report.hosts[1]?.observed?.reachable).toBe(false);
    expect(report.hosts[1]?.blockers).toContain("UNREACHABLE_NODE");
    expect(report.hosts[1]?.intent?.pinnedExceptions).toContain("work-t3");
    expect(report.onboarding.registrationTaint.candidateIds).toEqual([]);
    expect(report.onboarding.newWorker.hostIds).toEqual([]);
    expect(report.onboarding.intendedServer.hostIds).toEqual([]);
  });

  it.each([mixed, opportunistic])(
    "keeps an intermittent newcomer an opportunistic worker in %s",
    (name) => {
      const report = plan(pathFor(name));
      expect(report.quorum.profile).toBe("single-server-risk");
      expect(report.onboarding.newWorker.hostIds).toEqual(["candidate-a"]);
      expect(report.onboarding.intendedServer.hostIds).toEqual([]);
      const worker = report.hosts.find((host) => host.id === "candidate-a");
      expect(worker?.eligibility.etcd.reasons).toContain(
        "INTERMITTENT_AVAILABILITY"
      );
      expect(worker?.eligibility.storage.reasons).toContain(
        "INTERMITTENT_AVAILABILITY"
      );
      expect(worker?.eligibility.isolatedWork.eligible).toBe(true);
      expect(worker?.eligibility.modelJobs.reasons).toContain(
        "MISSING_GPU_PLUGIN"
      );
      if (name === opportunistic) {
        const held = report.hosts.find((host) => host.id === "candidate-b");
        expect(held?.blockers).toEqual(
          expect.arrayContaining(["UNAPPROVED_NODE", "UNKNOWN_HARDWARE"])
        );
        expect(report.onboarding.heldCandidateIds).toEqual(["candidate-b"]);
        expect(report.onboarding.registrationTaint).toEqual({
          flag: "--node-taint=homelab.io/unapproved=true:NoSchedule",
          candidateIds: ["candidate-a", "candidate-b"],
        });
      }
    }
  );

  it("targets exactly three voters only when both newcomers qualify", () => {
    const report = plan(pathFor(ha));
    expect(report.quorum).toEqual({
      profile: "three-server-ha-target",
      targetVotingServers: 3,
      intendedServerIds: ["server-1", "candidate-a", "candidate-b"],
    });
    expect(report.onboarding.intendedServer.hostIds).toEqual([
      "candidate-a",
      "candidate-b",
    ]);
    expect(report.onboarding.newWorker.hostIds).toEqual([]);
    expect(report.onboarding.heldCandidateIds).toEqual([]);
    expect(report.onboarding.registrationTaint.candidateIds).toEqual([
      "candidate-a",
      "candidate-b",
    ]);
    expect(report.onboarding.bootstrapWarning).toMatch(
      /can grow LVM and initialize a datastore; this tool never executes it/u
    );
    expect(report.onboarding.intendedServer.instructions.join(" ")).toMatch(
      /Do not register intended servers as agents/u
    );
    expect(report.onboarding.approvalChecklist.length).toBeGreaterThan(0);
    expect(report.onboarding.removalChecklist.length).toBeGreaterThan(0);

    const evidence = fixtureInput(ha);
    Object.assign(requiredHost(evidence.observed.hosts[3]), {
      timeSync: "unsynced",
    });
    const fallback = plan(privateFixture(evidence));
    expect(fallback.quorum.targetVotingServers).toBe(1);
    expect(fallback.onboarding.intendedServer.hostIds).toEqual([]);
    expect(fallback.onboarding.heldCandidateIds).toEqual([
      "candidate-a",
      "candidate-b",
    ]);
  });

  it.each([
    { blocker: "MISSING_MOUNT", mountStatus: "missing" },
    { blocker: "WRONG_MOUNT", mountStatus: "wrong-mount" },
  ])(
    "holds the HA transition when the existing server has $blocker",
    ({ blocker, mountStatus }) => {
      const evidence = fixtureInput(ha);
      const disk = { approvedUse: "etcd-data", filesystemId: "server-disk" };
      Object.assign(requiredHost(evidence.inventory.hosts[0]), {
        filesystems: [disk],
      });
      Object.assign(requiredHost(evidence.observed.hosts[0]), {
        filesystems: [
          { ...disk, freeBytes: 1024, localVolumeTies: [], mountStatus },
        ],
      });
      const report = plan(privateFixture(evidence));
      expect(report.hosts[0]?.blockers).toContain(blocker);
      expect(report.quorum.profile).toBe("single-server-risk");
      expect(report.onboarding.intendedServer.hostIds).toEqual([]);
    }
  );

  it("never routes an already registered candidate into a registration path or taint", () => {
    const evidence = fixtureInput(ha);
    Object.assign(requiredHost(evidence.observed.hosts[2]), {
      k3s: { role: "worker", version: K3S_VERSION },
    });
    const report = plan(privateFixture(evidence));
    expect(report.hosts[2]?.blockers).toContain("MISMATCHED_ROLE");
    expect(report.onboarding.registrationTaint.candidateIds).toEqual([
      "candidate-b",
    ]);
    expect(report.onboarding.heldCandidateIds).toEqual([
      "candidate-a",
      "candidate-b",
    ]);
  });
});

describe("fleet diagnostics", () => {
  it("does not verify or deduplicate blank addresses without reservation aliases", () => {
    const evidence = fixtureInput(ha);
    for (const index of [2, 3]) {
      const declared = requiredHost(evidence.inventory.hosts[index]);
      delete declared.addressRef;
      declared.privateAddress = " \t ";
      Object.assign(requiredHost(evidence.observed.hosts[index]), {
        network: {
          connectionType: "ethernet",
          defaultRouteCount: 1,
          dhcpReservation: "verified",
          nicCount: 1,
          nicRef: declared.nicRef,
          privateAddress: " ",
        },
      });
    }
    const report = plan(privateFixture(evidence));
    expect(report.quorum.targetVotingServers).toBe(1);
    for (const host of report.hosts.slice(2)) {
      expect(host.eligibility.etcd.reasons).toContain("UNVERIFIED_NETWORK");
      expect(host.blockers).not.toContain("DUPLICATE_ADDRESS");
    }
  });

  it("does not count the same physical machine under two candidate IDs", () => {
    const evidence = fixtureInput(ha);
    const hardwareId = "synthetic-hardware";
    Object.assign(requiredHost(evidence.inventory.hosts[2]), { hardwareId });
    Object.assign(requiredHost(evidence.observed.hosts[2]), { hardwareId });
    expect(plan(privateFixture(evidence)).quorum.targetVotingServers).toBe(3);

    Object.assign(requiredHost(evidence.observed.hosts[3]), { hardwareId });
    const report = plan(privateFixture(evidence));
    expect(report.quorum.targetVotingServers).toBe(1);
    expect(report.onboarding.intendedServer.hostIds).toEqual([]);
    expect(
      report.hosts
        .filter((host) =>
          host.eligibility.etcd.reasons.includes("DUPLICATE_HARDWARE_ID")
        )
        .map((host) => host.id)
    ).toEqual(["candidate-a", "candidate-b"]);
    expect(JSON.stringify(report)).not.toContain(hardwareId);
  });

  it("fails closed on duplicate logical IDs and equivalent private addresses", () => {
    const evidence = fixtureInput(ha);
    const [server, agent, candidate] = evidence.inventory.hosts;
    Object.assign(requiredHost(server), {
      privateAddress: "2001:db8:0:0:0:0:0:1",
    });
    Object.assign(requiredHost(agent), { privateAddress: "2001:db8::1" });
    evidence.inventory.hosts.push({ ...candidate });
    const report = inspect(privateFixture(evidence));
    expect(
      report.hosts
        .filter((host) => host.blockers.includes("DUPLICATE_ADDRESS"))
        .map((host) => host.id)
    ).toEqual(["server-1", "agent-1"]);
    expect(
      report.hosts
        .filter((host) => host.blockers.includes("DUPLICATE_HOST_ID"))
        .map((host) => host.id)
    ).toEqual(["candidate-a"]);
    expect(report.quorum.targetVotingServers).toBe(1);
  });

  it("explains stale, mismatched, ambiguous and unhealthy observations", () => {
    const evidence = fixtureInput(ha);
    Object.assign(requiredHost(evidence.observed.hosts[2]), {
      observedAt: "2026-06-29T12:00:00Z",
      network: {
        connectionType: "ethernet",
        dhcpReservation: "unverified",
        nicCount: 2,
        defaultRouteCount: 2,
        addressRef: "wrong-reservation",
      },
      k3s: { role: "server", version: "v1.0.0+k3s1" },
      timeSync: "unsynced",
    });
    const path = privateFixture(evidence);
    const report = inspect(path);
    expect(report.hosts[2]?.eligibility.etcd.reasons).toEqual(
      expect.arrayContaining([
        "STALE_OBSERVATION",
        "MISMATCHED_ROLE",
        "AMBIGUOUS_NIC",
        "AMBIGUOUS_DEFAULT_ROUTE",
        "UNVERIFIED_NETWORK",
        "TIME_SYNC_UNHEALTHY",
        "INVENTORY_MISMATCH",
        "UNSUPPORTED_K3S_VERSION",
      ])
    );
    const adjusted = inspect(path, [
      "--max-age-hours",
      "72",
      "--expected-k3s-version",
      "v1.0.0+k3s1",
    ]);
    expect(adjusted.hosts[2]?.blockers).not.toContain("STALE_OBSERVATION");
    expect(adjusted.hosts[2]?.blockers).not.toContain(
      "UNSUPPORTED_K3S_VERSION"
    );
    expect(adjusted.hosts[2]?.blockers).toContain("MISMATCHED_ROLE");
  });

  it("distinguishes wrong, missing and pinned mounts", () => {
    const evidence = fixtureInput(ha);
    Object.assign(requiredHost(evidence.inventory.hosts[2]), {
      filesystems: [
        {
          filesystemId: "quorum-disk",
          approvedUse: "etcd-data",
          mountPath: "/private/expected",
        },
      ],
    });
    Object.assign(requiredHost(evidence.observed.hosts[2]), {
      filesystems: [
        {
          filesystemId: "quorum-disk",
          approvedUse: "etcd-data",
          mountStatus: "mounted",
          freeBytes: 1024,
          localVolumeTies: ["data-tie"],
          mountPath: "/private/wrong",
        },
      ],
    });
    Object.assign(requiredHost(evidence.observed.hosts[3]), {
      filesystems: [],
    });
    const report = inspect(privateFixture(evidence));
    expect(report.hosts[2]?.filesystems[0]?.mountStatus).toBe("wrong-mount");
    expect(report.hosts[2]?.eligibility.etcd.reasons).toEqual(
      expect.arrayContaining(["WRONG_MOUNT", "LOCAL_VOLUME_TIE"])
    );
    expect(report.hosts[3]?.eligibility.etcd.reasons).toContain(
      "MISSING_MOUNT"
    );
  });

  it("handles absent declarations and observations without inventing evidence", () => {
    const evidence = fixtureInput(mixed);
    evidence.inventory.hosts.splice(1, 1);
    evidence.observed.hosts.pop();
    const report = inspect(privateFixture(evidence));
    expect(
      report.hosts.find((host) => host.id === "candidate-a")
    ).toMatchObject({
      observed: null,
      blockers: expect.arrayContaining(["MISSING_OBSERVATION"]),
    });
    expect(report.hosts.find((host) => host.id === "agent-1")).toMatchObject({
      intent: null,
      blockers: expect.arrayContaining([
        "UNAPPROVED_NODE",
        "INVENTORY_MISMATCH",
      ]),
    });
    const empty = inspect(
      privateFixture({
        inventory: { schemaVersion: "1", hosts: [] },
        observed: { schemaVersion: "1", hosts: [] },
      })
    );
    expect(empty.hosts).toEqual([]);
    expect(empty.quorum.profile).toBe("single-server-risk");
  });
});

describe("fleet CLI boundaries", () => {
  it("matches fixture and split-file output and is byte-for-byte repeatable", () => {
    const evidence = fixtureInput(ha);
    const inventory = privateFixture(evidence.inventory, "inventory.json");
    const observed = privateFixture(evidence.observed, "observed.json");
    for (const command of ["inspect", "plan"]) {
      const args = [command, "--fixture", pathFor(ha), ...settings];
      const first = output(args);
      expect(output(args)).toBe(first);
      expect(
        output([
          command,
          "--inventory",
          inventory,
          "--observed",
          observed,
          ...settings,
        ])
      ).toBe(first);
    }
  });

  it("emits no raw hardware identity, IP, MAC, or mount paths in either renderer", () => {
    const evidence = fixtureInput(ha);
    const [server, agent] = evidence.inventory.hosts;
    Object.assign(requiredHost(server), {
      privateAddress: "192.0.2.10",
      hardwareId: "private-hardware-serial",
    });
    Object.assign(requiredHost(agent), { privateAddress: "aa:bb:cc:dd:ee:ff" });
    Object.assign(requiredHost(evidence.inventory.hosts[2]), {
      filesystems: [
        {
          filesystemId: "quorum-disk",
          approvedUse: "etcd-data",
          mountPath: "/private/etcd",
        },
      ],
    });
    const path = privateFixture(evidence);
    for (const command of ["inspect", "plan"]) {
      for (const format of ["table", "json"]) {
        const rendered = output([
          command,
          "--fixture",
          path,
          "--now",
          now,
          "--format",
          format,
        ]);
        for (const privateValue of [
          "192.0.2.10",
          "aa:bb:cc:dd:ee:ff",
          "private-hardware-serial",
          "/private/etcd",
        ]) {
          expect(rendered).not.toContain(privateValue);
        }
      }
    }
  });

  it("does not echo invalid input, flags, paths or unexpected secret values", () => {
    const evidence = fixtureInput(ha);
    Object.assign(requiredHost(evidence.observed.hosts[0]), {
      token: "private-test-token",
    });
    const invalid = privateFixture(evidence, "private-path.json");
    for (const file of [
      invalid,
      nodePath.join(invalid, "missing-private-path"),
    ]) {
      const result = runFleet(["inspect", "--fixture", file, ...settings]);
      expect(result.exitCode).toBe(1);
      expect(result.stdout).toEqual([]);
      expect(result.stderr.join("\n")).not.toMatch(
        /private-(?:test-token|path)/u
      );
    }
    for (const flags of [
      ["--inventory", invalid],
      ["--fixture", invalid, "--observed", invalid],
      ["--fixture", invalid, "--now", "invalid-clock"],
      ["--fixture", invalid, "--max-age-hours", "0"],
      ["--fixture", invalid, "--format", "private-argument"],
      ["--fixture", invalid, "--fixture", invalid],
    ]) {
      const result = runFleet(["inspect", ...flags]);
      expect(result).toMatchObject({ exitCode: 2, stdout: [] });
      expect(result.stderr.join("\n")).not.toMatch(
        /private-(?:argument|path)|invalid-clock/u
      );
    }
  });

  it("runs both entrypoint paths without filesystem writes, subprocesses, network or home access", () => {
    const root = fileURLToPath(new URL("../../../", import.meta.url));
    const entry = fileURLToPath(
      new URL("../src/fleet-main.ts", import.meta.url)
    );
    for (const command of ["inspect", "plan"]) {
      const stdout = execFileSync(
        process.execPath,
        [
          "--permission",
          `--allow-fs-read=${root}`,
          entry,
          command,
          "--fixture",
          pathFor(ha),
          ...settings,
        ],
        { cwd: root, env: {}, encoding: "utf-8" }
      );
      expect(JSON.parse(stdout)).toMatchObject({
        schemaVersion: "1",
        quorum: { targetVotingServers: 3 },
      });
    }
  });
});
