import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { parse, parseAllDocuments } from "yaml";

import {
  decodeSnapshot,
  evaluate,
  formatReport,
} from "../src/longhorn-report.ts";
import type { Snapshot } from "../src/longhorn-report.ts";
import {
  LONGHORN_CHART_SHA256,
  LONGHORN_CHART_VERSION,
} from "../src/versions.ts";

const LONGHORN = path.resolve(import.meta.dirname, "../../../deploy/longhorn");
const G = 2 ** 30;

type Host = Snapshot["hosts"][number];
type Disk = Host["disks"][number];
type Volume = Snapshot["volumes"][number];
type Gate = NonNullable<Volume["gate"]>;

const disk = (over: Partial<Disk> = {}): Disk => ({
  approved: true,
  capacityBytes: 200 * G,
  filesystem: "fs-data",
  measuredAt: "2030-01-01T11:55:00Z",
  name: "data",
  otherCommittedBytes: 0,
  reservedBytes: 10 * G,
  role: "dedicated",
  usedBytes: 20 * G,
  ...over,
});

const host = (n: number, over: Partial<Host> = {}): Host => ({
  approved: true,
  disks: [disk()],
  name: `node-${n}`,
  online: true,
  physicalHost: `machine-${n}`,
  ...over,
});

const replica = (n: number) => ({
  filesystem: "fs-data",
  healthy: true,
  host: `node-${n}`,
  stale: false,
  usedBytes: 8 * G,
});

const volume = (over: Partial<Volume> = {}): Volume => ({
  expansionBytes: 5 * G,
  name: "data",
  namespace: "agents",
  replicas: [],
  sizeBytes: 20 * G,
  snapshotBytes: 10 * G,
  workload: "application",
  ...over,
});

const run = (hosts: Host[], volumes: Volume[] = [volume()]) =>
  evaluate({ hosts, now: "2030-01-01T12:00:00Z", volumes });

const verdicts = (report: ReturnType<typeof evaluate>) => [
  report.placeNow,
  report.rebuildAfterHostLoss,
];

describe("longhorn eligibility report", () => {
  it.each([
    [0, "no", "no"],
    [1, "no", "no"],
    [2, "yes", "no"],
    [3, "yes", "yes"],
  ])("with %i eligible hosts: place %s, rebuild %s", (count, now, after) => {
    const hosts = Array.from({ length: count }, (_, i) => host(i + 1));
    expect(verdicts(run(hosts))).toStrictEqual([now, after]);
  });

  it("does not count an offline host", () => {
    const report = run(
      [host(1), host(2), host(3, { online: false })],
      [volume({ replicas: [replica(1), replica(3)] })]
    );
    expect(verdicts(report)).toStrictEqual(["yes", "no"]);
    expect(report.excluded).toStrictEqual(["node-3/data: host offline"]);
    expect(report.volumes[0]?.flags).toStrictEqual([
      "on-offline-host",
      "degraded",
    ]);
    expect(report.volumes[0]?.intended).toStrictEqual([
      "node-1:fs-data",
      "node-2:fs-data",
    ]);
  });

  it("budgets a filesystem once however many disks report it", () => {
    // 200 - 20 used - 30 floor = 150 GiB, not 300.
    const twice = [disk(), disk({ name: "same-filesystem" })];
    const large = volume({ sizeBytes: 140 * G });
    const report = run(
      [host(1, { disks: twice }), host(2, { disks: twice })],
      [large]
    );
    expect(report.placeNow).toBe("no");
  });

  it("never counts two copies on one physical host as redundancy", () => {
    const report = run(
      [host(1), host(2, { physicalHost: "machine-1" })],
      [volume({ replicas: [replica(1), replica(2)] })]
    );
    expect(report.placeNow).toBe("no");
    expect(report.volumes[0]?.flags).toStrictEqual(["colocated", "degraded"]);
  });

  it("separates insufficient rebuild space from placement", () => {
    const small = host(3, { disks: [disk({ capacityBytes: 60 * G })] });
    expect(verdicts(run([host(1), host(2), small]))).toStrictEqual([
      "yes",
      "no",
    ]);
  });

  it("reserves what thin replicas and unlisted volumes can still consume", () => {
    const committed = disk({ otherCommittedBytes: 120 * G });
    const hosts = [1, 2].map((n) => host(n, { disks: [committed] }));
    expect(run(hosts).placeNow).toBe("no");
  });

  it("changes nothing when a root-only host joins unapproved", () => {
    const root = disk({ approved: false, filesystem: "fs-root", role: "root" });
    const joined = host(3, { approved: false, disks: [root] });
    const report = run([host(1), host(2), joined]);
    expect(verdicts(report)).toStrictEqual(["yes", "no"]);
    expect(report.excluded).toStrictEqual([
      "node-3/data: not operator-approved",
    ]);
  });

  it("requires both the host and the disk to be approved", () => {
    expect(run([host(1), host(2, { approved: false })]).placeNow).toBe("no");
    const unapproved = host(2, { disks: [disk({ approved: false })] });
    expect(run([host(1), unapproved]).placeNow).toBe("no");
  });

  it.each(["work", "nas"] as const)("never uses %s storage", (role) => {
    const hosts = [host(1), host(2, { disks: [disk({ role })] })];
    expect(run(hosts).placeNow).toBe("no");
  });

  it.each([
    ["device", disk({ role: "unknown" })],
    ["filesystem", disk({ filesystem: null })],
    ["usage", disk({ usedBytes: null })],
    ["age", disk({ measuredAt: "2030-01-01T10:00:00Z" })],
  ])("blocks on an unknown or stale %s", (_, unknown) => {
    const report = run([host(1), host(2), host(3, { disks: [unknown] })]);
    expect(verdicts(report)).toStrictEqual(["blocked", "blocked"]);
  });

  it("blocks on unknown volume and replica measurements", () => {
    const hosts = [host(1), host(2), host(3)];
    expect(run(hosts, [volume({ snapshotBytes: null })]).placeNow).toBe(
      "blocked"
    );
    const unmeasured = { ...replica(1), usedBytes: null };
    expect(run(hosts, [volume({ replicas: [unmeasured] })]).placeNow).toBe(
      "blocked"
    );
  });

  it("shows stale copies and refuses to invent a source", () => {
    const stale = { ...replica(1), stale: true };
    const report = run(
      [host(1), host(2), host(3)],
      [volume({ replicas: [stale] })]
    );
    expect(report.placeNow).toBe("no");
    expect(report.volumes[0]?.flags).toStrictEqual([
      "stale",
      "degraded",
      "no-healthy-source",
    ]);
  });

  it.each([
    volume({ namespace: "work-t3code", workload: "application" }),
    volume({ namespace: "photos" }),
    volume({ namespace: "database" }),
    volume({ workload: "database-replication" }),
  ])("refuses local-only $namespace $workload", (local) => {
    const report = run([host(1), host(2), host(3)], [local]);
    expect(report.placeNow).toBe("blocked");
    expect(report.refused).toHaveLength(1);
    expect(report.volumes[0]?.intended).toStrictEqual([]);
  });

  it("moves a healthy copy off a disk that is not approved", () => {
    const root = disk({ approved: false, filesystem: "fs-root", role: "root" });
    const report = run(
      [host(1, { disks: [root, disk()] }), host(2)],
      [volume({ replicas: [{ ...replica(1), filesystem: "fs-root" }] })]
    );
    expect(report.placeNow).toBe("yes");
    expect(report.volumes[0]?.flags).toStrictEqual([
      "on-ineligible-disk",
      "degraded",
    ]);
  });

  const gate: Gate = {
    fencing: { method: "powered-off", verifiedAt: "2030-01-01T11:59:00Z" },
    offNodeBackup: true,
    operatorApproved: true,
    restoreVerifiedAt: "2029-12-30T00:00:00Z",
    singleWriter: true,
  };

  it.each<[Partial<Gate>, string[]]>([
    [{}, []],
    [{ fencing: null }, ["old writer not fenced"]],
    [
      {
        fencing: { method: "powered-off", verifiedAt: "2030-01-01T09:00:00Z" },
      },
      ["stale fencing evidence"],
    ],
    [
      { fencing: { method: "not-ready", verifiedAt: "2030-01-01T11:59:00Z" } },
      ["unsafe fencing method: not-ready"],
    ],
    [
      {
        fencing: {
          method: "storage-network-isolated",
          verifiedAt: "2030-01-01T11:59:00Z",
        },
      },
      ["unsafe fencing method: storage-network-isolated"],
    ],
    [{ offNodeBackup: false }, ["no off-node backup"]],
    [{ restoreVerifiedAt: null }, ["restore not verified in the last 30 days"]],
    [{ singleWriter: false }, ["single writer not established"]],
    [{ operatorApproved: false }, ["operator has not approved"]],
  ])("gates cutover on %o", (change, reasons) => {
    const report = run(
      [host(1), host(2)],
      [volume({ gate: { ...gate, ...change } })]
    );
    expect(report.volumes[0]?.gate).toStrictEqual(reasons);
  });

  it.effect("reads the checked-in fixtures", () =>
    Effect.gen(function* fixtures() {
      const load = (file: string) =>
        decodeSnapshot(
          readFileSync(path.join(LONGHORN, "fixtures", file), "utf-8")
        ).pipe(Effect.map(evaluate));
      const unapproved = yield* load("two-hosts-unapproved.json");
      expect(verdicts(unapproved)).toStrictEqual(["no", "no"]);
      const three = yield* load("three-hosts.json");
      expect(verdicts(three)).toStrictEqual(["yes", "yes"]);
      expect(formatReport(three)).toContain("two distinct copies now: yes");
    })
  );
});

describe("longhorn-report command", () => {
  const cli = (...args: string[]) =>
    spawnSync(
      process.execPath,
      [
        path.resolve(import.meta.dirname, "../src/longhorn-report-main.ts"),
        ...args,
      ],
      { encoding: "utf-8" }
    ).status;
  const fixture = (file: string) => path.join(LONGHORN, "fixtures", file);

  it("exits 0 only when two copies can be placed now", () => {
    expect(cli(fixture("three-hosts.json"))).toBe(0);
    expect(cli(fixture("two-hosts-unapproved.json"))).toBe(1);
    expect(cli()).toBe(2);
  });
});

const hasHelm = spawnSync("helm", ["version"]).status === 0;

// CI must render; a laptop without helm may skip.
describe.skipIf(!hasHelm && !process.env.CI)("pinned chart render", () => {
  const release = `longhorn-${LONGHORN_CHART_VERSION}`;
  const render = (chart: Buffer) => {
    const dir = mkdtempSync(path.join(tmpdir(), "longhorn-chart-"));
    try {
      const file = path.join(dir, `${release}.tgz`);
      writeFileSync(file, chart);
      return parseAllDocuments(
        execFileSync(
          "helm",
          [
            "template",
            "longhorn",
            file,
            "--namespace",
            "longhorn-system",
            "--values",
            path.join(LONGHORN, "values.yaml"),
          ],
          { encoding: "utf-8", maxBuffer: 32 * 1024 * 1024 }
        )
      ).map((doc) => doc.toJSON());
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  };

  it.effect(
    "renders default deny and no automatic forced detach",
    () =>
      Effect.gen(function* pinnedChart() {
        const response = yield* Effect.promise(() =>
          fetch(
            `https://github.com/longhorn/charts/releases/download/${release}/${release}.tgz`
          )
        );
        const chart = Buffer.from(
          yield* Effect.promise(() => response.arrayBuffer())
        );
        expect(createHash("sha256").update(chart).digest("hex")).toBe(
          LONGHORN_CHART_SHA256
        );
        const rendered = render(chart);
        const data = (name: string, key: string) =>
          parse(
            rendered.find(
              (doc) => doc?.kind === "ConfigMap" && doc.metadata.name === name
            ).data[key]
          );
        expect(
          data("longhorn-default-setting", "default-setting.yaml")
        ).toMatchObject({
          "allow-volume-creation-with-degraded-availability": false,
          "create-default-disk-labeled-nodes": true,
          "node-down-pod-deletion-policy": "do-nothing",
          "replica-disk-soft-anti-affinity": false,
          "replica-soft-anti-affinity": false,
          "storage-over-provisioning-percentage": "100",
        });
        expect(
          data("longhorn-storageclass", "storageclass.yaml").metadata
            .annotations
        ).toMatchObject({
          "storageclass.kubernetes.io/is-default-class": "false",
        });
      }),
    60_000
  );
});

describe("opt-in profile", () => {
  const read = (file: string) =>
    parse(readFileSync(path.join(LONGHORN, file), "utf-8"));

  it("is not applied with the base and only targets approved disks", () => {
    expect(read("base/kustomization.yaml").resources).not.toContain(
      "../profile/storageclass.yaml"
    );
    const storageClass = read("profile/storageclass.yaml");
    expect(storageClass.metadata.annotations).toStrictEqual({
      "storageclass.kubernetes.io/is-default-class": "false",
    });
    expect(storageClass.parameters).toMatchObject({
      diskSelector: "homelab-approved",
      replicaSoftAntiAffinity: "disabled",
    });
  });

  it("rehearses only on its own claims and deletes nothing", () => {
    const documents = (file: string) =>
      parseAllDocuments(
        readFileSync(path.join(LONGHORN, `rehearsal/${file}.yaml`), "utf-8")
      ).map((doc) => doc.toJSON());
    const claims = documents("pvcs").map((doc) => doc.metadata.name);
    for (const file of ["pvcs", "writer", "reader", "rollback"]) {
      for (const doc of documents(file)) {
        expect(doc.metadata.namespace).toBe("longhorn-rehearsal");
      }
    }
    for (const file of ["writer", "reader", "rollback"]) {
      const pod = read(`rehearsal/${file}.yaml`);
      for (const { persistentVolumeClaim } of pod.spec.volumes) {
        expect(claims).toContain(persistentVolumeClaim.claimName);
      }
      expect(pod.spec.containers[0].command.join(" ")).not.toMatch(/\brm\b/u);
    }
  });
});
