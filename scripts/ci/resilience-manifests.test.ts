import { expect, it } from "@effect/vitest";
import YAML from "yaml";

import { manifests as knowledge } from "../../deploy/knowledge/manifests.ts";
import { manifests as loki } from "../../deploy/loki/manifests.ts";
import { manifests as nas } from "../../deploy/nas-backup/manifests.ts";
import { manifests as postgres } from "../../deploy/postgres/manifests.ts";
import { manifests as metrics } from "../../deploy/victoriametrics/manifests.ts";

const fastFailover = ["not-ready", "unreachable"].map((condition) => ({
  effect: "NoExecute",
  key: `node.kubernetes.io/${condition}`,
  operator: "Exists",
  tolerationSeconds: 30,
}));

it("reschedules the singleton metrics scraper and ingest worker after 30 seconds of a node taint", () => {
  const [ingest] = knowledge["deployment-knowledge-ingest.yaml"];
  const scraper = metrics["kube-state-metrics.yaml"].find(
    (doc) => doc.kind === "Deployment"
  );
  expect(scraper?.spec).toMatchObject({
    replicas: 1,
    template: { spec: { tolerations: fastFailover } },
  });
  expect(ingest.spec).toMatchObject({
    replicas: 1,
    strategy: { type: "Recreate" },
    template: { spec: { tolerations: fastFailover } },
  });
  expect(ingest.spec.template.spec.containers[0].env).toContainEqual({
    name: "KNOWLEDGE_INGEST_CLAIM_BATCH",
    value: "1",
  });
});

it("clusters the one Alloy log source and keeps positions and the WAL on per-peer claims", () => {
  const [config, service, collector] = loki["alloy.yaml"];
  expect(config.data["config.alloy"]).toMatch(
    /clustering\s*\{\s*enabled = true/u
  );
  expect(config.data["config.alloy"]).toMatch(/wal\s*\{\s*enabled = true/u);
  expect(config.data["config.alloy"]).toContain('regex         = "^photos$"');
  expect(service.spec.selector).toEqual(collector.spec.selector.matchLabels);
  expect(collector.spec).toMatchObject({
    replicas: 2,
    serviceName: service.metadata.name,
    template: {
      spec: {
        tolerations: fastFailover,
        topologySpreadConstraints: [{ whenUnsatisfiable: "ScheduleAnyway" }],
      },
    },
    volumeClaimTemplates: [{ metadata: { name: "data" } }],
  });
  const [alloy] = collector.spec.template.spec.containers;
  expect(alloy.args).toContain("--cluster.enabled");
  expect(alloy.args).toContain("--storage.path=/var/lib/alloy/data");
  expect(alloy.volumeMounts).toContainEqual({
    mountPath: "/var/lib/alloy",
    name: "data",
  });
});

it("schedules isolated restores that read the backup instead of the live data", () => {
  const pgBackup = postgres["backup.yaml"]
    .filter((doc) => doc.kind === "CronJob")
    .find((doc) => doc.metadata.name === "pg-backup");
  expect(pgBackup?.spec.jobTemplate.spec.template.spec).toMatchObject({
    containers: [
      {
        args: [expect.stringContaining("--stdin-filename knowledge.dump")],
        name: "upload",
      },
    ],
    initContainers: [{ name: "pg-backup" }],
  });
  const pgDrill = postgres["backup.yaml"]
    .filter((doc) => doc.kind === "CronJob")
    .find((doc) => doc.metadata.name === "pg-restore-drill");
  const nasDrill = nas["jobs.yaml"].find(
    (doc) => doc.metadata.name === "nas-restore-drill"
  );
  expect(pgDrill?.spec).toMatchObject({
    concurrencyPolicy: "Forbid",
    schedule: "0 5 * * *",
  });
  const pgPod = pgDrill?.spec.jobTemplate.spec.template.spec;
  expect(pgPod).toMatchObject({
    automountServiceAccountToken: false,
    initContainers: [
      {
        args: [
          expect.stringContaining("restore latest --host pg-primary --verify"),
        ],
        name: "download",
      },
    ],
  });
  expect(pgPod?.volumes).not.toContainEqual(
    expect.objectContaining({ name: "backup" })
  );
  expect(pgPod?.containers[0].env).toBeUndefined();
  expect(pgPod?.containers[0].args?.[0]).toContain(
    "pg_restore --exit-on-error"
  );
  expect(nasDrill?.spec).toMatchObject({
    concurrencyPolicy: "Forbid",
    schedule: "30 3 * * 4",
  });
  const nasPod = nasDrill?.spec.jobTemplate.spec.template.spec;
  expect(nasPod).not.toHaveProperty("nodeSelector");
  expect(nasPod?.volumes).not.toContainEqual(
    expect.objectContaining({ name: "nas" })
  );
  expect(nasPod?.containers[0].args[0]).toContain("--verify --target /verify");
});

it("alerts on every scheduled backup and drill, without alerting on the suspended cleanup template", () => {
  const [config] = metrics["backup-alerts.yaml"];
  const rules = config.data["backup.yaml"];
  expect(YAML.parse(rules)).toMatchObject({
    groups: [
      {
        name: "backup-resilience",
        rules: expect.arrayContaining([
          expect.objectContaining({ alert: "LatestBackupJobFailed" }),
        ]),
      },
    ],
  });
  for (const cron of [
    ...postgres["backup.yaml"],
    ...nas["jobs.yaml"],
    ...nas["pvc-backups.yaml"],
  ]) {
    if (cron.kind === "CronJob") {
      const selector = `cronjob="${cron.metadata.name}"`;
      if ("suspend" in cron.spec && cron.spec.suspend) {
        expect(rules).not.toContain(selector);
      } else {
        expect(rules).toContain(selector);
      }
    }
  }
});

it("backs up PVCs read-only and verifies the remote repository without PVC access", () => {
  const jobs = nas["pvc-backups.yaml"].filter((doc) => doc.kind === "CronJob");
  const backups = jobs.filter(
    (doc) => doc.metadata.name !== "pvc-backup-verify"
  );
  expect(backups).toHaveLength(14);
  for (const job of backups) {
    const claim = job.metadata.name.replace(/^pvc-backup-/u, "");
    const pod = job.spec.jobTemplate.spec.template.spec;
    expect(pod.volumes).toContainEqual({
      name: "source",
      persistentVolumeClaim: { claimName: claim, readOnly: true },
    });
    if (job.metadata.namespace === "work") {
      expect(pod.containers[0].env).toContainEqual({
        name: "RESTIC_REPOSITORY",
        valueFrom: {
          secretKeyRef: { key: "repository", name: "pvc-backup-b2" },
        },
      });
    }
  }
  for (const drill of jobs.filter(
    (doc) => doc.metadata.name === "pvc-backup-verify"
  )) {
    const pod = drill.spec.jobTemplate.spec.template.spec;
    expect(pod.volumes).not.toContainEqual(
      expect.objectContaining({ name: "source" })
    );
    expect(pod.containers[0].args?.[0]).toContain("check --read-data-subset");
  }
});
