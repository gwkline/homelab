import {
  dnsEgress,
  externalSecret,
  publicInternet,
} from "../../scripts/ci/manifest-schema.ts";
import type {
  CronJobManifest,
  ManifestBundle,
} from "../../scripts/ci/manifest-schema.ts";
import { RESTIC_IMAGE } from "../nas-backup/manifests.ts";

const namespace = "database";
const clusterName = "pg-primary";
const barmanPlugin = "barman-cloud.cloudnative-pg.io";
const barmanObjectName = "pg-primary-backup";
const backupName = "pg-backup";
const restoreName = "pg-restore-drill";
const offsiteB2 = "pg-offsite-b2";
const offsitePassword = "pg-offsite-restic";
const ownerSecret = `${clusterName}-knowledge-owner`;
const priorityClassName = "homelab-platform";
const hostnameTopology = "kubernetes.io/hostname";
const pgTextsearchImage =
  "ghcr.io/gwkline/homelab/pg-textsearch@sha256:8076cc6902d6ebadbd66419988bd0612a3ca93ed0601eb6a5edd21857bca2790";
// Match the pgvector extension pin in base/cluster-image-catalog.yaml.
const pgvectorImage =
  "ghcr.io/cloudnative-pg/pgvector:0.8.7-202611122352-18-trixie@sha256:969f10190a34052c88492d5632ce3e49c042b59553ed363427235abdf93457d2";

// Match the operand pin in base/cluster-image-catalog.yaml.
// renovate: datasource=docker depName=ghcr.io/cloudnative-pg/postgresql
export const backupImage =
  "ghcr.io/cloudnative-pg/postgresql:18.7-202611122305-minimal-trixie@sha256:b98ae0b74a12f20ccff32219be0e33fdd35c7e2e8e73c8bff9173f1128e167d1";

const backupClaim = () => ({
  name: "backup",
  persistentVolumeClaim: {
    claimName: backupName,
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
  volumes: NonNullable<PodSpec["volumes"]>,
  init?: Container
): PodSpec => ({
  automountServiceAccountToken: false,
  containers: [workload],
  ...(init && { initContainers: [init] }),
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
printf '%s\\n' "$out" > /tmp/completed-dump
echo "backup ok $out sha256:$(sha256sum "$out" | cut -d' ' -f1) $(du -h "$out" | cut -f1)"
keep=$((RETENTION_DAYS + 1))
ls -1t /backup/knowledge-*.dump | tail -n +"$keep" | while read -r old; do
  find "$old" -type f -mtime +"$RETENTION_DAYS" -delete
done
echo "kept $(ls -1 /backup/knowledge-*.dump | wc -l) dump(s)"
`;

const offsiteRestic = (
  name: string,
  script: string,
  readDump: boolean
): Container => ({
  ...container(
    name,
    script,
    [
      tmpMount,
      { mountPath: "/etc/restic", name: "restic-password", readOnly: true },
      ...(readDump
        ? [{ mountPath: "/backup", name: "backup", readOnly: true }]
        : []),
    ],
    [
      {
        name: "B2_ACCOUNT_ID",
        valueFrom: { secretKeyRef: { key: "keyID", name: offsiteB2 } },
      },
      {
        name: "B2_ACCOUNT_KEY",
        valueFrom: { secretKeyRef: { key: "appKey", name: offsiteB2 } },
      },
      {
        name: "RESTIC_REPOSITORY",
        value: "b2:gwkline-homelab-nas:/restic-postgres",
      },
      { name: "RESTIC_PASSWORD_FILE", value: "/etc/restic/password" },
      { name: "RESTIC_CACHE_DIR", value: "/tmp/restic-cache" },
    ]
  ),
  image: RESTIC_IMAGE,
});

const offsitePasswordVolume = {
  name: "restic-password",
  secret: { secretName: offsitePassword },
};

const uploadScript = `if ! restic cat config >/dev/null; then
  restic init
fi
restic --retry-lock=15m backup --host pg-primary --stdin --stdin-filename knowledge.dump < "$(cat /tmp/completed-dump)"
restic --retry-lock=15m forget --keep-daily 30 --keep-weekly 8 --prune
`;

const downloadScript = `restic --retry-lock=15m restore latest --host pg-primary --verify --target /tmp/offsite
`;

const restoreDrillScript = `latest=/tmp/offsite/knowledge.dump
[ -s "$latest" ] || { echo "No completed offsite backup dump found"; exit 1; }
[ -z "$(find "$latest" -mmin +2160 -print)" ] || { echo "Latest backup is over 36 hours old"; exit 1; }

export PGHOST=/tmp/socket PGUSER=postgres
unset PGPORT
mkdir -m 700 "$PGHOST"
initdb --pgdata=/tmp/restore --auth=trust --username="$PGUSER" >/dev/null
cat >> /tmp/restore/postgresql.conf <<'CONF'
listen_addresses = ''
unix_socket_directories = '/tmp/socket'
extension_control_path = '$system:/extensions/pgvector/share:/extensions/pg-textsearch/share'
dynamic_library_path = '$libdir:/extensions/pgvector/lib:/extensions/pg-textsearch/lib'
shared_preload_libraries = 'pg_textsearch'
shared_buffers = '32MB'
CONF
trap 'pg_ctl --pgdata=/tmp/restore --mode=immediate --wait stop >/dev/null || true' EXIT
pg_ctl --pgdata=/tmp/restore --log=/tmp/restore.log --wait start || { tail -n 30 /tmp/restore.log >&2; exit 1; }
createdb knowledge_restore
pg_restore --exit-on-error --no-owner --no-privileges --dbname=knowledge_restore "$latest"
psql --no-psqlrc --dbname=knowledge_restore --set=ON_ERROR_STOP=1 --command='SELECT count(*) FROM public.document_version; SELECT count(*) FROM public.ingest_job;'
echo "Scratch database restore succeeded for $latest"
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
    plugins: [
      {
        isWALArchiver: true,
        name: barmanPlugin,
        parameters: { barmanObjectName },
      },
    ],
    postgresql: {
      extensions: [
        { name: "pgvector" },
        {
          image: { reference: pgTextsearchImage },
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
    externalSecret(offsiteB2, namespace, "backblaze-b2", [
      ["keyID", "key_id"],
      ["appKey", "secret_key"],
    ]),
    externalSecret(offsitePassword, namespace, "restic-nas", ["password"]),
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: { name: "allow-pg-offsite-egress", namespace },
      spec: {
        egress: [
          dnsEgress,
          { ports: [{ port: 443, protocol: "TCP" }], to: [publicInternet] },
        ],
        podSelector: {
          matchExpressions: [
            { key: "app", operator: "In", values: [backupName, restoreName] },
          ],
        },
        policyTypes: ["Egress"],
      },
    },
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
        activeDeadlineSeconds: 7200,
        backoffLimit: 2,
        template: {
          metadata: { labels: { app: backupName } },
          spec: pod(
            offsiteRestic("upload", uploadScript, true),
            [
              backupClaim(),
              {
                name: "ca",
                secret: { defaultMode: 0o400, secretName: `${clusterName}-ca` },
              },
              offsitePasswordVolume,
              tmpVolume,
            ],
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
                { name: "PGCONNECT_TIMEOUT", value: "10" },
                retentionDays,
              ]
            )
          ),
        },
        ttlSecondsAfterFinished: 604_800,
      },
      schedule: "30 2 * * *",
      successfulJobsHistoryLimit: 3,
    }),
    cronJob(restoreName, {
      concurrencyPolicy: "Forbid",
      failedJobsHistoryLimit: 3,
      job: {
        activeDeadlineSeconds: 3600,
        backoffLimit: 0,
        template: {
          metadata: { labels: { app: restoreName } },
          spec: pod(
            container("restore-dump", restoreDrillScript, [
              tmpMount,
              {
                mountPath: "/extensions/pgvector",
                name: "pgvector",
                readOnly: true,
              },
              {
                mountPath: "/extensions/pg-textsearch",
                name: "pg-textsearch",
                readOnly: true,
              },
            ]),
            [
              { emptyDir: { sizeLimit: "25Gi" }, name: "tmp" },
              {
                image: { pullPolicy: "IfNotPresent", reference: pgvectorImage },
                name: "pgvector",
              },
              {
                image: {
                  pullPolicy: "IfNotPresent",
                  reference: pgTextsearchImage,
                },
                name: "pg-textsearch",
              },
              offsitePasswordVolume,
            ],
            offsiteRestic("download", downloadScript, false)
          ),
        },
        ttlSecondsAfterFinished: 2_592_000,
      },
      schedule: "0 5 * * *",
      startingDeadlineSeconds: 7200,
      successfulJobsHistoryLimit: 3,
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
      apiVersion: "barmancloud.cnpg.io/v1",
      kind: "ObjectStore",
      metadata: { name: barmanObjectName, namespace },
      spec: {
        configuration: {
          data: { compression: "gzip", encryption: "AES256", jobs: 2 },
          destinationPath: "s3://gwkline-homelab-pg-pitr/",
          endpointURL: "https://s3.us-west-004.backblazeb2.com",
          s3Credentials: {
            accessKeyId: { key: "keyID", name: "pg-backup-b2" },
            secretAccessKey: { key: "appKey", name: "pg-backup-b2" },
          },
          wal: { compression: "gzip", encryption: "AES256", maxParallel: 2 },
        },
        instanceSidecarConfiguration: {
          env: [
            {
              name: "AWS_REQUEST_CHECKSUM_CALCULATION",
              value: "when_required",
            },
            {
              name: "AWS_RESPONSE_CHECKSUM_VALIDATION",
              value: "when_required",
            },
          ],
        },
        retentionPolicy: "14d",
      },
    },
    {
      apiVersion: "postgresql.cnpg.io/v1",
      kind: "ScheduledBackup",
      metadata: { name: "pg-primary-barman-daily", namespace },
      spec: {
        backupOwnerReference: "cluster",
        cluster: { name: clusterName },
        immediate: true,
        method: "plugin",
        pluginConfiguration: { name: barmanPlugin },
        schedule: "0 0 3 * * *",
        target: "prefer-standby",
      },
    },
  ],
  "pooler.yaml": [...pooler("rw"), ...pooler("ro")],
} satisfies ManifestBundle;
