import { expect, it } from "@effect/vitest";
import YAML from "yaml";

import { manifests as executor } from "../../deploy/executor/manifests.ts";
import { manifests as knowledge } from "../../deploy/knowledge/manifests.ts";
import { manifests as loki } from "../../deploy/loki/manifests.ts";
import { manifests as nas } from "../../deploy/nas-backup/manifests.ts";
import { manifests as photos } from "../../deploy/photos/manifests.ts";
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
          expect.objectContaining({
            alert: "BackupMetricsSourceDown",
            expr: 'min(up{job="kube-state-metrics"}) != 1 or absent(up{job="kube-state-metrics"})',
            for: "0m",
          }),
          expect.objectContaining({ alert: "LatestBackupJobFailed" }),
        ]),
      },
    ],
  });
  expect(rules.indexOf("- alert: BackupMetricsSourceDown")).toBeLessThan(
    rules.indexOf("- alert: BackupScheduleStale")
  );
  for (const cron of [
    ...executor["backup-cronjob.yaml"],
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
        const schedule = `{namespace="${cron.metadata.namespace}",${selector}}`;
        expect(rules).toContain(
          `or absent(kube_cronjob_created${schedule})\n          and on () (up{job="kube-state-metrics"} == 1)`
        );
      }
    }
  }
});

it("covers the daily executor backup at 36 hours and considers its failed jobs", () => {
  const [config, evaluator] = metrics["backup-alerts.yaml"];
  const rules = config.data["backup.yaml"];
  expect(executor["backup-cronjob.yaml"][0]).toMatchObject({
    kind: "CronJob",
    metadata: { name: "executor-backup", namespace: "agents" },
    spec: { schedule: "17 3 * * *" },
  });
  expect(YAML.parse(rules)).toMatchObject({
    groups: [
      {
        rules: expect.arrayContaining([
          expect.objectContaining({
            alert: "BackupScheduleStale",
            expr: expect.stringMatching(
              /kube_cronjob_status_last_successful_time\{namespace="agents",cronjob="executor-backup"\}.* > 129600/su
            ),
          }),
          expect.objectContaining({
            alert: "LatestBackupJobFailed",
            expr: expect.stringMatching(
              /owner_name=~"[^"]*\bexecutor-backup\b[^"]*".*kube_cronjob_status_last_successful_time\{namespace=~"[^"]*\bagents\b[^"]*"\}/su
            ),
          }),
        ]),
      },
    ],
  });
  expect(evaluator.spec.template.spec.containers[0].args).toContain(
    "-notifier.blackhole"
  );
});

it("backs up PVCs read-only and verifies the remote repository without PVC access", () => {
  const jobs = nas["pvc-backups.yaml"].filter((doc) => doc.kind === "CronJob");
  const backups = jobs.filter(
    (doc) =>
      doc.metadata.name !== "pvc-backup-verify" &&
      doc.metadata.name !== "work-vm-restore-drill"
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
          secretKeyRef: { key: "repository", name: "work-backup-b2" },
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

it("keeps Photos backups opt-in and restores without live Photos storage or credentials", () => {
  const jobs = photos["backup.yaml"];
  const backup = jobs.find((job) => job.metadata.name === "photos-backup");
  const drill = jobs.find(
    (job) => job.metadata.name === "photos-restore-drill"
  );
  for (const job of [backup, drill]) {
    expect(job?.metadata.namespace).toBe("photos");
    expect(job?.spec.suspend).toBe(true);
  }
  const backupPod = backup?.spec.jobTemplate.spec.template.spec;
  expect(backupPod?.volumes).toContainEqual({
    name: "media",
    persistentVolumeClaim: { claimName: "photos-media", readOnly: true },
  });
  expect(backupPod?.containers[0].volumeMounts).toContainEqual({
    mountPath: "/media",
    name: "media",
    readOnly: true,
    subPath: "library",
  });
  const drillPod = drill?.spec.jobTemplate.spec.template.spec;
  expect(drillPod).not.toHaveProperty("nodeSelector");
  for (const volume of drillPod?.volumes ?? []) {
    expect(volume).not.toHaveProperty("persistentVolumeClaim");
    expect(volume).not.toHaveProperty("hostPath");
  }
  expect(JSON.stringify(drillPod)).not.toMatch(
    /photos-server|photos-db-bootstrap/u
  );
});

it("only alerts on active Photos schedules and always monitors the Work VM drill", () => {
  const [config] = metrics["backup-alerts.yaml"];
  const { groups } = YAML.parse(config.data["backup.yaml"]) as {
    groups: { rules: { alert: string; expr: string }[] }[];
  };
  const rules = groups.flatMap((group) => group.rules);
  const stale = rules.filter((rule) => rule.alert === "BackupScheduleStale");
  for (const [cronjob, maxAge] of [
    ["photos-backup", 129_600],
    ["photos-restore-drill", 691_200],
  ] as const) {
    const selector = `{namespace="photos",cronjob="${cronjob}"}`;
    const matching = stale.filter((rule) => rule.expr.includes(selector));
    expect(matching).toHaveLength(1);
    expect(matching[0]?.expr).toContain(
      `> ${maxAge}) and on (namespace, cronjob) (kube_cronjob_spec_suspend${selector} == 0)`
    );
    expect(matching[0]?.expr).not.toContain("absent(");
  }
  const work = '{namespace="work",cronjob="work-vm-restore-drill"}';
  const staleWork = stale.find((rule) => rule.expr.includes(work));
  expect(staleWork?.expr).toContain(
    `> 129600 or absent(kube_cronjob_created${work})`
  );
  expect(staleWork?.expr).toContain(
    'and on () (up{job="kube-state-metrics"} == 1)'
  );
  expect(staleWork?.expr).not.toContain("spec_suspend");

  const failed = rules.find((rule) => rule.alert === "LatestBackupJobFailed");
  const owners = /owner_name=~"(?<names>[^"]+)"/u
    .exec(failed?.expr ?? "")
    ?.groups?.names?.split("|");
  expect(owners).toEqual(
    expect.arrayContaining([
      "photos-backup",
      "photos-restore-drill",
      "work-vm-restore-drill",
    ])
  );
  const photosFilter =
    '{namespace="photos",cronjob=~"photos-backup|photos-restore-drill"}';
  expect(failed?.expr).toContain(
    `and on (namespace, cronjob) (kube_cronjob_spec_suspend${photosFilter} == 0)`
  );
  expect(failed?.expr).toMatch(
    /kube_cronjob_created\{namespace=~"[^"]*\bwork\b/u
  );
});

it("loads operations alerts alongside backup alerts with database scrape and kube-state-metrics guards", () => {
  const [config, evaluator] = metrics["backup-alerts.yaml"];
  expect(config.data["backup.yaml"]).toContain("BackupScheduleStale");
  expect(evaluator.spec.template.spec.containers[0]?.args).toEqual(
    expect.arrayContaining(["-rule=/rules/*/*.yaml", "-notifier.blackhole"])
  );
  expect(YAML.parse(config.data["operations.yaml"])).toMatchObject({
    groups: [
      {
        name: "homelab-operations",
        rules: [
          {
            alert: "NodeRootFilesystemNearlyFull",
            expr: [
              '(max by (node) (100 * (1 - node_filesystem_avail_bytes{job="node-exporter",mountpoint="/"} / (node_filesystem_size_bytes{job="node-exporter",mountpoint="/"} > 0))) >= 90)',
              'and on (node) (up{job="node-exporter"} == 1)',
            ].join(" "),
            for: "15m",
          },
          {
            alert: "NodeRootFilesystemLowHeadroom",
            expr: [
              'max by (node) ((node_filesystem_avail_bytes{job="node-exporter",mountpoint="/"} < 18e9) and (node_filesystem_size_bytes{job="node-exporter",mountpoint="/"} > 0))',
              'and on (node) (up{job="node-exporter"} == 1)',
            ].join(" "),
            for: "2m",
          },
          {
            alert: "NodeRootFilesystemMetricsDown",
            expr: [
              "max by (node) (",
              '  (up{job="node-exporter"} == 0)',
              '  or absent(up{job="node-exporter"})',
              '  or ((up{job="node-exporter"} == 1) unless on (node) (node_filesystem_avail_bytes{job="node-exporter",mountpoint="/"} and (node_filesystem_size_bytes{job="node-exporter",mountpoint="/"} > 0)))',
              "  or (",
              '    (kube_node_info{job="kube-state-metrics"} and on () (up{job="kube-state-metrics"} == 1))',
              '    unless on (node) (up{job="node-exporter"} == 1)',
              "  )",
              ")",
            ].join("\n"),
            for: "15m",
          },
          {
            alert: "KnowledgeBacklogDeep",
            expr: 'knowledge_backlog_depth{job="knowledge-ingest"} > 100',
            for: "15m",
          },
          {
            alert: "KnowledgeBacklogDrainStale",
            expr: [
              '(knowledge_backlog_depth{job="knowledge-ingest"} > 0)',
              'and (time() - knowledge_backlog_oldest_outstanding_timestamp_seconds{job="knowledge-ingest"} > 86400)',
              'and (time() - knowledge_backlog_last_success_timestamp_seconds{job="knowledge-ingest"} > 86400)',
            ].join(" "),
            for: "15m",
          },
          {
            alert: "KnowledgeBacklogMetricsDown",
            expr: 'max(up{job="knowledge-ingest"}) == 0 or absent(up{job="knowledge-ingest"})',
            for: "15m",
          },
          {
            alert: "ImageAdmissionWebhookDeploymentUnavailable",
            annotations: {
              summary:
                "The image admission webhook Deployment is missing or has no available replicas",
            },
            expr: expect.stringMatching(
              /^\(\s+max by \(namespace, deployment\) \(kube_deployment_status_replicas_available\{namespace="cosign-system",deployment="policy-controller-webhook"\}\) == 0\s+or absent\(kube_deployment_status_replicas_available\{namespace="cosign-system",deployment="policy-controller-webhook"\}\)\s+\) and on \(\) \(up\{job="kube-state-metrics"\} == 1\)$/u
            ),
            for: "5m",
          },
        ],
      },
    ],
  });
});

it("runs a root-only exporter with a recursively read-only host mount in an isolated namespace", () => {
  const [namespace, daemon, ingress, role, binding] =
    metrics["node-exporter.yaml"];
  expect(namespace.metadata.labels).toEqual({
    "pod-security.kubernetes.io/audit": "baseline",
    "pod-security.kubernetes.io/enforce": "privileged",
    "pod-security.kubernetes.io/warn": "baseline",
  });
  const pod = daemon.spec.template.spec;
  const [container] = pod.containers;
  expect(pod.automountServiceAccountToken).toBe(false);
  expect(pod.volumes).toEqual([
    { hostPath: { path: "/", type: "Directory" }, name: "rootfs" },
  ]);
  expect(container).toMatchObject({
    args: expect.arrayContaining([
      "--collector.disable-defaults",
      "--collector.filesystem",
      "--collector.filesystem.mount-points-exclude=^/.+",
      "--path.procfs=/host/proc",
      "--path.rootfs=/host",
    ]),
    image: expect.stringMatching(
      /^quay\.io\/prometheus\/node-exporter:[^@]+@sha256:[0-9a-f]{64}$/u
    ),
    securityContext: {
      allowPrivilegeEscalation: false,
      capabilities: { drop: ["ALL"] },
      privileged: false,
      readOnlyRootFilesystem: true,
      runAsNonRoot: true,
    },
    volumeMounts: [
      {
        mountPath: "/host",
        name: "rootfs",
        readOnly: true,
        recursiveReadOnly: "Enabled",
      },
    ],
  });
  const fsTypesExclude = container?.args
    .find((arg) => arg.startsWith("--collector.filesystem.fs-types-exclude="))
    ?.split("=")[1];
  expect(fsTypesExclude).toBeDefined();
  expect("overlay").not.toMatch(new RegExp(fsTypesExclude ?? "", "u"));
  expect("proc").toMatch(new RegExp(fsTypesExclude ?? "", "u"));
  expect(daemon.metadata.namespace).toBe(namespace.metadata.name);
  expect(ingress.spec).toEqual({
    ingress: [
      {
        from: [
          {
            namespaceSelector: {
              matchLabels: { "kubernetes.io/metadata.name": "agents" },
            },
            podSelector: { matchLabels: { app: "victoriametrics" } },
          },
        ],
        ports: [{ port: 9100, protocol: "TCP" }],
      },
    ],
    podSelector: daemon.spec.selector,
    policyTypes: ["Ingress", "Egress"],
  });
  expect(role.rules).toEqual([
    { apiGroups: [""], resources: ["pods"], verbs: ["list", "watch"] },
  ]);
  expect(role.metadata.namespace).toBe(namespace.metadata.name);
  expect(binding.metadata.namespace).toBe(namespace.metadata.name);
  expect(binding.roleRef).toMatchObject({
    kind: "Role",
    name: role.metadata.name,
  });
  expect(binding.subjects).toEqual([
    { kind: "ServiceAccount", name: "victoriametrics", namespace: "agents" },
  ]);

  const scrape = metrics["victoriametrics.yaml"].find(
    (doc) => doc.kind === "ConfigMap"
  );
  expect(YAML.parse(scrape?.data["promscrape.yml"] ?? "")).toMatchObject({
    scrape_configs: expect.arrayContaining([
      {
        job_name: "node-exporter",
        kubernetes_sd_configs: [
          { namespaces: { names: [namespace.metadata.name] }, role: "pod" },
        ],
        metric_relabel_configs: [
          {
            action: "keep",
            regex: "node_filesystem_(avail|size)_bytes",
            source_labels: ["__name__"],
          },
        ],
        relabel_configs: [
          {
            action: "keep",
            regex: "node-exporter;metrics",
            source_labels: [
              "__meta_kubernetes_pod_label_app",
              "__meta_kubernetes_pod_container_port_name",
            ],
          },
          {
            source_labels: ["__meta_kubernetes_pod_node_name"],
            target_label: "node",
          },
          {
            source_labels: ["__meta_kubernetes_pod_node_name"],
            target_label: "instance",
          },
        ],
      },
    ]),
  });
});

it("scrapes Knowledge ingest through its internal Service without exposing it via Ingress", () => {
  const scrape = metrics["victoriametrics.yaml"].find(
    (doc) => doc.kind === "ConfigMap"
  );
  expect(YAML.parse(scrape?.data["promscrape.yml"] ?? "")).toMatchObject({
    scrape_configs: expect.arrayContaining([
      {
        job_name: "knowledge-ingest",
        metrics_path: "/metrics",
        static_configs: [{ targets: ["knowledge-ingest.agents.svc:3100"] }],
      },
    ]),
  });

  const [service] = knowledge["service-knowledge-ingest.yaml"];
  const [ingress] = knowledge["ingress-knowledge.yaml"];
  expect(service.spec).toMatchObject({
    ports: [{ port: 3100 }],
    type: "ClusterIP",
  });
  expect(ingress.spec.defaultBackend.service.name).not.toBe(
    service.metadata.name
  );
  const policy = knowledge["netpol-knowledge.yaml"].find(
    (doc) => doc.metadata.name === "allow-to-knowledge-ingest"
  );
  expect(policy?.spec).toMatchObject({
    ingress: [
      {
        from: expect.arrayContaining([
          { podSelector: { matchLabels: { app: "victoriametrics" } } },
        ]),
        ports: [{ port: 3100, protocol: "TCP" }],
      },
    ],
    podSelector: { matchLabels: service.spec.selector },
  });
});

it("verifies the offsite Work VM disk without access to the source node", () => {
  const drill = nas["pvc-backups.yaml"]
    .filter((doc) => doc.kind === "CronJob")
    .find((doc) => doc.metadata.name === "work-vm-restore-drill");
  if (!drill) {
    throw new Error("missing Work VM restore drill");
  }
  expect(drill.metadata.namespace).toBe("work");
  expect(drill.spec).toMatchObject({
    concurrencyPolicy: "Forbid",
    schedule: "30 4 * * *",
    startingDeadlineSeconds: 21_600,
  });
  const pod = drill.spec.jobTemplate.spec.template.spec;
  expect(pod).not.toHaveProperty("nodeSelector");
  for (const volume of pod.volumes ?? []) {
    expect(volume).not.toHaveProperty("persistentVolumeClaim");
    expect(volume).not.toHaveProperty("hostPath");
  }
  expect(pod).toMatchObject({
    automountServiceAccountToken: false,
    securityContext: { runAsNonRoot: true },
    volumes: [
      { name: "password", secret: { secretName: "work-backup-restic" } },
      { emptyDir: { sizeLimit: "8Gi" }, name: "tmp" },
      { emptyDir: { sizeLimit: "1Mi" }, name: "verify" },
    ],
  });
  const [restic] = pod.containers;
  for (const [name, key] of [
    ["RESTIC_REPOSITORY", "repository"],
    ["B2_ACCOUNT_ID", "keyID"],
    ["B2_ACCOUNT_KEY", "appKey"],
  ]) {
    expect(restic?.env).toContainEqual({
      name,
      valueFrom: { secretKeyRef: { key, name: "work-backup-b2" } },
    });
  }
  expect(restic?.args?.[0]).toContain("snapshots --json --host work-docker-vm");
  expect(restic?.args?.[0]).toContain("129600");
  expect(restic?.args?.[0]).toContain("check --read-data-subset=1/4");
  expect(restic?.args?.[0]).toContain('dump "$id" "$image" | head -c 512');
  expect(restic?.args?.[0]).toContain("514649fb");
});
