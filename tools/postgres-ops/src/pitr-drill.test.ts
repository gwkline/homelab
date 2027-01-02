import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";

import { expect, it } from "vitest";
import { parse, parseAllDocuments } from "yaml";

import {
  buildRecoveryCluster,
  validateRecoveryTarget,
  verifyArchiveContinuity,
} from "./pitr-drill.ts";

const base = new URL("../../../deploy/postgres/base/", import.meta.url);
const read = (name: string) => readFileSync(new URL(name, base), "utf-8");
const metadata = { name: "pg-primary", namespace: "database" };
const affinity = {
  enablePodAntiAffinity: true,
  podAntiAffinityType: "preferred",
  topologyKey: "kubernetes.io/hostname",
};
const synchronous = { dataDurability: "preferred", method: "any", number: 1 };
const pluginName = "barman-cloud.cloudnative-pg.io";
const objectStoreName = "pg-primary-backup";
const configuration = {
  data: { compression: "gzip", encryption: "AES256", jobs: 2 },
  destinationPath: "s3://gwkline-homelab-pg-pitr/",
  endpointURL: "https://s3.us-west-004.backblazeb2.com",
  s3Credentials: {
    accessKeyId: { key: "keyID", name: "pg-backup-b2" },
    secretAccessKey: { key: "appKey", name: "pg-backup-b2" },
  },
  wal: { compression: "gzip", encryption: "AES256", maxParallel: 2 },
};

it("wires B2 archiving and scheduled backups without requiring multiple nodes", () => {
  const cluster: unknown = parse(read("cluster.yaml"));
  expect(cluster).toMatchObject({
    apiVersion: "postgresql.cnpg.io/v1",
    kind: "Cluster",
    metadata,
    spec: {
      instances: 3,
      plugins: [
        {
          isWALArchiver: true,
          name: pluginName,
          parameters: { barmanObjectName: objectStoreName },
        },
      ],
      postgresql: { synchronous },
    },
  });
  expect(cluster).toHaveProperty("spec.affinity", affinity);
  expect(cluster).not.toHaveProperty("spec.backup");
  const [store, schedule] = parseAllDocuments(read("pitr.yaml")).map(
    (doc): unknown => doc.toJS()
  );
  expect(store).toMatchObject({
    apiVersion: "barmancloud.cnpg.io/v1",
    kind: "ObjectStore",
    metadata: { name: objectStoreName, namespace: metadata.namespace },
    spec: {
      configuration,
      instanceSidecarConfiguration: {
        env: [
          { name: "AWS_REQUEST_CHECKSUM_CALCULATION", value: "when_required" },
          { name: "AWS_RESPONSE_CHECKSUM_VALIDATION", value: "when_required" },
        ],
      },
      retentionPolicy: "14d",
    },
  });
  expect(schedule).toMatchObject({
    apiVersion: "postgresql.cnpg.io/v1",
    kind: "ScheduledBackup",
    metadata: {
      name: "pg-primary-barman-daily",
      namespace: metadata.namespace,
    },
    spec: {
      backupOwnerReference: "cluster",
      cluster: { name: metadata.name },
      immediate: true,
      method: "plugin",
      pluginConfiguration: { name: pluginName },
      schedule: "0 0 3 * * *",
      target: "prefer-standby",
    },
  });
  expect(parse(read("pitr-secrets.yaml"))).toMatchObject({
    apiVersion: "external-secrets.io/v1",
    kind: "ExternalSecret",
    metadata: { name: "pg-backup-b2", namespace: metadata.namespace },
    spec: {
      data: Object.values(configuration.s3Credentials).map(({ key, name }) => ({
        remoteRef: { key: `${name}/${key}` },
        secretKey: key,
      })),
      refreshInterval: "24h",
      secretStoreRef: { kind: "ClusterSecretStore", name: "onepassword" },
      target: { creationPolicy: "Owner", name: "pg-backup-b2" },
    },
  });
  expect(parse(read("kustomization.yaml"))).toMatchObject({
    resources: expect.arrayContaining([
      "cluster.yaml",
      "pitr.yaml",
      "pitr-secrets.yaml",
    ]),
  });
});

it("lets the PostgreSQL instances reach the B2 HTTPS endpoint without opening private networks", () => {
  const policies: unknown[] = parseAllDocuments(read("netpol.yaml")).map(
    (doc) => doc.toJS()
  );
  expect(policies).toContainEqual(
    expect.objectContaining({
      kind: "NetworkPolicy",
      metadata: {
        name: "allow-instance-egress",
        namespace: metadata.namespace,
      },
      spec: expect.objectContaining({
        egress: expect.arrayContaining([
          {
            ports: [{ port: 443, protocol: "TCP" }],
            to: [
              {
                ipBlock: {
                  cidr: "0.0.0.0/0",
                  except: [
                    "10.0.0.0/8",
                    "172.16.0.0/12",
                    "192.168.0.0/16",
                    "169.254.0.0/16",
                    "100.64.0.0/10",
                  ],
                },
              },
            ],
          },
        ]),
        podSelector: {
          matchLabels: {
            "cnpg.io/cluster": metadata.name,
            "cnpg.io/podRole": "instance",
          },
        },
        policyTypes: ["Egress"],
      }),
    })
  );
});

it.each([
  { targetTime: "2026-12-23T03:00:00.123456Z" },
  { targetLSN: "A/90000001" },
])(
  "uses the archive only as a restore source for an isolated Cluster at %o",
  (target) => {
    const cluster = buildRecoveryCluster("pg-pitr-drill", target);
    expect(cluster).toMatchObject({
      apiVersion: "postgresql.cnpg.io/v1",
      kind: "Cluster",
      metadata: { name: "pg-pitr-drill", namespace: "database" },
      spec: {
        bootstrap: {
          recovery: { recoveryTarget: target, source: "pg-primary" },
        },
        externalClusters: [
          {
            name: "pg-primary",
            plugin: {
              name: pluginName,
              parameters: {
                barmanObjectName: objectStoreName,
                serverName: "pg-primary",
              },
            },
          },
        ],
        instances: 3,
        postgresql: { synchronous },
      },
    });
    expect(cluster.spec.affinity).toStrictEqual(affinity);
    expect(cluster.spec).not.toHaveProperty("backup");
    expect(cluster.spec).not.toHaveProperty("plugins");
    expect(cluster.spec.bootstrap).not.toHaveProperty("initdb");
  }
);

it("sets the Barman backupID for a named restore point", () => {
  const backupId = "20261223T025500";
  const targetName = "before-migration";
  const target = { backupId, targetName };
  const expected = { backupID: backupId, targetName };
  expect(validateRecoveryTarget(target)).toStrictEqual(expected);
  expect(
    buildRecoveryCluster("pg-pitr-drill", target).spec.bootstrap.recovery
      .recoveryTarget
  ).toStrictEqual(expected);
});

it("trims the Barman backupId without changing the literal restore point name", () => {
  const targetName = " before-migration ";
  const cluster = buildRecoveryCluster("pg-pitr-drill", {
    backupId: " 20261223T025500 ",
    targetName,
  });
  expect(cluster.spec.bootstrap.recovery.recoveryTarget).toStrictEqual({
    backupID: "20261223T025500",
    targetName,
  });
});

it.each([
  [{ targetLSN: " a/0 " }, { targetLSN: "A/0" }],
  [
    { targetTime: " 2026-12-23T03:00:00Z " },
    { targetTime: "2026-12-23T03:00:00Z" },
  ],
])(
  "normalizes whitespace around numeric recovery targets: %o",
  (target, expected) => {
    expect(validateRecoveryTarget(target)).toStrictEqual(expected);
  }
);

it("rejects named restore points without a Barman backup ID", () => {
  const target = { targetName: "before-migration" };
  expect(() => validateRecoveryTarget(target)).toThrow(/require.*backupId/u);
  expect(() => buildRecoveryCluster("pg-pitr-drill", target)).toThrow(
    /require.*backupId/u
  );
});

it.each([
  null,
  {},
  { targetLSN: "1/0", targetTime: "2026-12-23T03:00:00Z" },
  { targetTime: "2026-12-23T03:00:00" },
  { targetTime: "2026-12-23T03:00:00+01:00" },
  { targetTime: "2026-02-29T03:00:00Z" },
  { targetLSN: "1/100000000" },
  { targetLSN: "1/G" },
  { targetName: 123 },
  { targetName: " " },
  { targetName: "é".repeat(32) },
  { backupId: " ", targetName: "before-migration" },
  { backupId: "20261223T025500", targetLSN: "1/0" },
])("rejects invalid, empty or conflicting recovery targets: %o", (target) => {
  expect(() => validateRecoveryTarget(target)).toThrow();
});

it("rejects the production Cluster name", () => {
  expect(() =>
    buildRecoveryCluster("pg-primary", { targetLSN: "0/1" })
  ).toThrow(/new CNPG Cluster name/u);
});

const segmentBytes = 1024 * 1024;
const walFixture = (name: string, fill: number) => {
  const bytes = Buffer.alloc(segmentBytes, fill);
  return {
    gzip: gzipSync(bytes),
    name,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
};

// Cross a 4 GiB LSN rollover on timeline 2.
const backup = {
  completedAt: "2026-12-23T03:00:00Z",
  endLSN: "1/FFF00010",
  startLSN: "1/FFF00000",
  timeline: 2,
};
const first = walFixture("000000020000000100000FFF", 1);
const middle = walFixture("000000020000000200000000", 2);
const last = walFixture("000000020000000200000001", 3);
const archive = {
  backups: [backup],
  segmentBytes,
  target: {
    lsn: "2/00100001",
    time: "2026-12-23T03:00:00.000001Z",
    timeline: 2,
  },
  wal: [last, first, middle],
};

it("verifies complete, intact WAL from a completed backup to the target", () => {
  expect(() => verifyArchiveContinuity(archive)).not.toThrow();
});

it("rejects a target before the first complete base backup and an empty backup catalog", () => {
  expect(() =>
    verifyArchiveContinuity({
      ...archive,
      target: { ...archive.target, time: "2026-12-23T02:59:59Z" },
    })
  ).toThrow(/No completed base backup/u);
  expect(() => verifyArchiveContinuity({ ...archive, backups: [] })).toThrow(
    /No completed base backup/u
  );
});

it("rejects empty, gapped or wrong-timeline WAL archives", () => {
  expect(() => verifyArchiveContinuity({ ...archive, wal: [] })).toThrow(
    `Missing WAL segment ${first.name}`
  );
  expect(() =>
    verifyArchiveContinuity({ ...archive, wal: [first, last] })
  ).toThrow(`Missing WAL segment ${middle.name}`);
  expect(() =>
    verifyArchiveContinuity({
      ...archive,
      wal: [first, { ...middle, name: "000000010000000200000000" }, last],
    })
  ).toThrow(`Missing WAL segment ${middle.name}`);
});

it("rejects a truncated gzip, short WAL or same-length corruption", () => {
  expect(() =>
    verifyArchiveContinuity({
      ...archive,
      wal: [first, { ...middle, gzip: middle.gzip.subarray(0, -8) }, last],
    })
  ).toThrow(/Unreadable WAL segment/u);
  expect(() =>
    verifyArchiveContinuity({
      ...archive,
      wal: [
        first,
        { ...middle, gzip: gzipSync(Buffer.alloc(segmentBytes - 1)) },
        last,
      ],
    })
  ).toThrow(/Truncated WAL segment/u);
  expect(() =>
    verifyArchiveContinuity({
      ...archive,
      wal: [first, { ...middle, gzip: first.gzip }, last],
    })
  ).toThrow(/WAL checksum mismatch/u);
});
