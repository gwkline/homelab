import type {
  CronJobManifest,
  ManifestBundle,
} from "../../scripts/ci/manifest-schema.ts";

const namespace = "database";
const clusterName = "pg-primary";
const backupName = "pg-backup";
const ownerSecret = `${clusterName}-knowledge-owner`;
const priorityClassName = "homelab-platform";
const hostnameTopology = "kubernetes.io/hostname";

// Match the operand pin in base/cluster-image-catalog.yaml.
// renovate: datasource=docker depName=ghcr.io/cloudnative-pg/postgresql
export const backupImage =
  "ghcr.io/cloudnative-pg/postgresql:18.7-202611122305-minimal-trixie@sha256:b98ae0b74a12f20ccff32219be0e33fdd35c7e2e8e73c8bff9173f1128e167d1";

const backupClaim = (readOnly = false) => ({
  name: "backup",
  persistentVolumeClaim: {
    claimName: backupName,
    ...(readOnly && { readOnly }),
  },
});
const tmpVolume = { emptyDir: {}, name: "tmp" };
const tmpMount = { mountPath: "/tmp", name: "tmp" };
const retentionDays = { name: "RETENTION_DAYS", value: "14" };

type JobSpec = CronJobManifest["spec"]["jobTemplate"]["spec"];
type PodSpec = JobSpec["template"]["spec"];
type Container = PodSpec["containers"][number];

const container = (
  name: string,
  script: string,
  volumeMounts: NonNullable<Container["volumeMounts"]>,
  env?: Container["env"]
): Container => ({
  args: [script],
  command: ["/bin/sh", "-eu", "-c"],
  ...(env && { env }),
  image: backupImage,
  name,
  resources: {
    limits: { memory: "512Mi" },
    requests: { cpu: "100m", memory: "128Mi" },
  },
  securityContext: {
    allowPrivilegeEscalation: false,
    capabilities: { drop: ["ALL"] },
    readOnlyRootFilesystem: true,
  },
  volumeMounts,
});

const pod = (
  workload: Container,
  volumes: NonNullable<PodSpec["volumes"]>
): PodSpec => ({
  automountServiceAccountToken: false,
  containers: [workload],
  restartPolicy: "Never",
  securityContext: {
    fsGroup: 26,
    runAsGroup: 26,
    runAsNonRoot: true,
    runAsUser: 26,
    seccompProfile: { type: "RuntimeDefault" },
  },
  volumes,
});

const cronJob = (
  name: string,
  {
    job,
    ...schedule
  }: Omit<CronJobManifest["spec"], "jobTemplate"> & {
    readonly job: JobSpec;
  }
): CronJobManifest => ({
  apiVersion: "batch/v1",
  kind: "CronJob",
  metadata: { name, namespace },
  spec: { ...schedule, jobTemplate: { spec: job } },
});

const backupScript = `set -eu
ts="$(date -u +%Y%m%d%H%M%S)"
out="/backup/knowledge-$ts.dump"
trap 'rm -f "$out.tmp"' EXIT
# A fresh pod can out-run kube-router's policy sync and get
# its first connection attempt REJECTed; retry the connect
# phase instead of failing the night's backup.
n=0
until pg_dump --format=custom --file="$out.tmp"; do
  n=$((n + 1))
  [ "$n" -ge 6 ] && { echo "backup failed: connect refused after $n attempts"; exit 1; }
  echo "pg_dump attempt $n failed; retrying in 20s"
  rm -f "$out.tmp"
  sleep 20
done
# A dump that cannot be read back is not a backup.
pg_restore --list "$out.tmp" >/dev/null
mv "$out.tmp" "$out"
echo "backup ok $out sha256:$(sha256sum "$out" | cut -d' ' -f1) $(du -h "$out" | cut -f1)"
keep=$((RETENTION_DAYS + 1))
ls -1t /backup/knowledge-*.dump | tail -n +"$keep" | while read -r old; do
  find "$old" -type f -mtime +"$RETENTION_DAYS" -delete
done
echo "kept $(ls -1 /backup/knowledge-*.dump | wc -l) dump(s)"
`;

const restoreDrillScript = `export LC_ALL=C
latest=""
for dump in /backup/knowledge-*.dump; do
  [ -f "$dump" ] && [ ! -L "$dump" ] || continue
  stamp=\${dump#/backup/knowledge-}
  stamp=\${stamp%.dump}
  case "$stamp" in *[!0-9]*) continue ;; esac
  [ "\${#stamp}" -eq 14 ] || continue
  latest=$dump
done
[ -n "$latest" ] || { echo "No completed backup dump found"; exit 1; }
pg_restore --list "$latest" >/dev/null
sha256sum -- "$latest"
`;

const cleanupScript = `export LC_ALL=C
set --
for dump in /backup/knowledge-*.dump; do
  [ -f "$dump" ] && [ ! -L "$dump" ] || continue
  stamp=\${dump#/backup/knowledge-}
  stamp=\${stamp%.dump}
  case "$stamp" in *[!0-9]*) continue ;; esac
  [ "\${#stamp}" -eq 14 ] || continue
  set -- "$@" "$dump"
done
removed=0
while [ "$#" -gt "$RETENTION_DAYS" ] && [ "$removed" -lt 50 ]; do
  expired="$(find "$1" -type f -mtime +"$RETENTION_DAYS" -print)"
  if [ -n "$expired" ]; then
    rm -f -- "$expired"
    removed=$((removed + 1))
  fi
  shift
done
echo "Pruned $removed old completed dump(s)"
`;

const cluster = {
  apiVersion: "postgresql.cnpg.io/v1",
  kind: "Cluster",
  metadata: { name: clusterName, namespace },
  spec: {
    affinity: {
      enablePodAntiAffinity: true,
      podAntiAffinityType: "preferred",
      topologyKey: hostnameTopology,
    },
    backup: {
      barmanObjectStore: {
        data: { compression: "gzip", jobs: 2 },
        destinationPath: "s3://gwkline-homelab-pg-pitr/",
        endpointURL: "https://s3.us-west-004.backblazeb2.com",
        s3Credentials: {
          accessKeyId: { key: "keyID", name: "pg-backup-b2" },
          secretAccessKey: { key: "appKey", name: "pg-backup-b2" },
        },
        wal: { compression: "gzip", maxParallel: 2 },
      },
      retentionPolicy: "14d",
    },
    bootstrap: { initdb: { dataChecksums: true } },
    enableSuperuserAccess: false,
    imageCatalogRef: {
      apiGroup: "postgresql.cnpg.io",
      kind: "ClusterImageCatalog",
      major: 18,
      name: "postgresql-minimal-trixie",
    },
    instances: 3,
    managed: {
      roles: [
        {
          connectionLimit: 40,
          login: true,
          name: "knowledge_owner",
          passwordSecret: { name: ownerSecret },
          superuser: false,
        },
      ],
    },
    postgresql: {
      extensions: [
        { name: "pgvector" },
        {
          image: {
            reference:
              "ghcr.io/gwkline/homelab/pg-textsearch@sha256:8076cc6902d6ebadbd66419988bd0612a3ca93ed0601eb6a5edd21857bca2790",
          },
          name: "pg-textsearch",
        },
      ],
      parameters: { statement_timeout: "5s" },
      shared_preload_libraries: ["pg_textsearch"],
      synchronous: { dataDurability: "preferred", method: "any", number: 1 },
    },
    priorityClassName,
    resources: {
      limits: { memory: "2Gi" },
      requests: { cpu: "250m", memory: "1Gi" },
    },
    storage: { size: "20Gi", storageClass: "local-path" },
  },
} as const;

const pooler = (type: "rw" | "ro") => {
  const name = `${clusterName}-pooler-${type}`;
  const metadata = { name, namespace };
  const selector = { matchLabels: { "cnpg.io/poolerName": name } };
  return [
    {
      apiVersion: "postgresql.cnpg.io/v1",
      kind: "Pooler",
      metadata,
      spec: {
        cluster: { name: clusterName },
        instances: 2,
        pgbouncer: {
          parameters: {
            default_pool_size: "10",
            ignore_startup_parameters: "statement_timeout",
            max_client_conn: "200",
            max_prepared_statements: "100",
          },
          poolMode: "transaction",
        },
        template: {
          spec: {
            containers: [
              {
                name: "pgbouncer",
                resources: {
                  limits: { memory: "256Mi" },
                  requests: { cpu: "50m", memory: "64Mi" },
                },
              },
            ],
            priorityClassName,
            topologySpreadConstraints: [
              {
                labelSelector: selector,
                maxSkew: 1,
                topologyKey: hostnameTopology,
                whenUnsatisfiable: "ScheduleAnyway",
              },
            ],
          },
        },
        type,
      },
    },
    {
      apiVersion: "policy/v1",
      kind: "PodDisruptionBudget",
      metadata,
      spec: {
        minAvailable: 1,
        selector,
        unhealthyPodEvictionPolicy: "AlwaysAllow",
      },
    },
  ] as const;
};

export const manifests = {
  "backup.yaml": [
    {
      apiVersion: "v1",
      kind: "PersistentVolumeClaim",
      metadata: { name: backupName, namespace },
      spec: {
        accessModes: ["ReadWriteOnce"],
        resources: { requests: { storage: "5Gi" } },
        storageClassName: "local-path",
      },
    },
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: { name: "allow-backup-egress", namespace },
      spec: {
        egress: [
          {
            ports: [
              { port: 53, protocol: "UDP" },
              { port: 53, protocol: "TCP" },
            ],
            to: [
              {
                namespaceSelector: {
                  matchLabels: { "kubernetes.io/metadata.name": "kube-system" },
                },
                podSelector: { matchLabels: { "k8s-app": "kube-dns" } },
              },
            ],
          },
          {
            ports: [{ port: 5432, protocol: "TCP" }],
            to: [
              {
                namespaceSelector: {
                  matchLabels: { "kubernetes.io/metadata.name": namespace },
                },
                podSelector: {
                  matchLabels: {
                    "cnpg.io/cluster": clusterName,
                    "cnpg.io/podRole": "instance",
                  },
                },
              },
            ],
          },
        ],
        podSelector: { matchLabels: { app: backupName } },
        policyTypes: ["Egress"],
      },
    },
    cronJob(backupName, {
      concurrencyPolicy: "Forbid",
      failedJobsHistoryLimit: 3,
      job: {
        backoffLimit: 2,
        template: {
          metadata: { labels: { app: backupName } },
          spec: pod(
            container(
              backupName,
              backupScript,
              [
                { mountPath: "/backup", name: "backup" },
                { mountPath: "/certs", name: "ca", readOnly: true },
                tmpMount,
              ],
              [
                { name: "PGHOST", value: `${clusterName}-rw.${namespace}.svc` },
                { name: "PGDATABASE", value: "knowledge" },
                {
                  name: "PGUSER",
                  valueFrom: {
                    secretKeyRef: { key: "username", name: ownerSecret },
                  },
                },
                {
                  name: "PGPASSWORD",
                  valueFrom: {
                    secretKeyRef: { key: "password", name: ownerSecret },
                  },
                },
                { name: "PGSSLMODE", value: "verify-full" },
                { name: "PGSSLROOTCERT", value: "/certs/ca.crt" },
                retentionDays,
              ]
            ),
            [
              backupClaim(),
              {
                name: "ca",
                secret: { defaultMode: 0o400, secretName: `${clusterName}-ca` },
              },
              tmpVolume,
            ]
          ),
        },
        ttlSecondsAfterFinished: 604_800,
      },
      schedule: "30 2 * * *",
      successfulJobsHistoryLimit: 3,
    }),
    cronJob("pg-restore-drill", {
      job: {
        activeDeadlineSeconds: 900,
        backoffLimit: 0,
        template: {
          spec: pod(
            container("verify-dump", restoreDrillScript, [
              { mountPath: "/backup", name: "backup", readOnly: true },
              tmpMount,
            ]),
            [backupClaim(true), tmpVolume]
          ),
        },
        ttlSecondsAfterFinished: 2_592_000,
      },
      schedule: "0 0 * * *",
      suspend: true,
    }),
    cronJob("pg-backup-cleanup", {
      job: {
        activeDeadlineSeconds: 300,
        backoffLimit: 0,
        template: {
          spec: pod(
            container(
              "prune-old-dumps",
              cleanupScript,
              [{ mountPath: "/backup", name: "backup" }],
              [retentionDays]
            ),
            [backupClaim()]
          ),
        },
        ttlSecondsAfterFinished: 604_800,
      },
      schedule: "0 0 * * *",
      suspend: true,
    }),
  ],
  "cluster.yaml": [cluster],
  "pitr.yaml": [
    {
      apiVersion: "postgresql.cnpg.io/v1",
      kind: "ScheduledBackup",
      metadata: { name: "pg-primary-barman-daily", namespace },
      spec: {
        backupOwnerReference: "cluster",
        cluster: { name: clusterName },
        immediate: true,
        method: "barmanObjectStore",
        schedule: "0 0 3 * * *",
        target: "prefer-standby",
      },
    },
  ],
  "pooler.yaml": [...pooler("rw"), ...pooler("ro")],
} satisfies ManifestBundle;
