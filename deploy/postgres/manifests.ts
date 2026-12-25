import type {
  CronJobManifest,
  ManifestBundle,
} from "../../scripts/ci/manifest-schema.ts";

const namespace = "database";
const clusterName = "pg-primary";
const backupName = "pg-backup";
const ownerSecret = `${clusterName}-knowledge-owner`;
const pgTextsearchImage =
  "ghcr.io/gwkline/homelab/pg-textsearch@sha256:8076cc6902d6ebadbd66419988bd0612a3ca93ed0601eb6a5edd21857bca2790";
// Match the pgvector extension pin in base/cluster-image-catalog.yaml.
const pgvectorImage =
  "ghcr.io/cloudnative-pg/pgvector:0.8.7-202611122352-18-trixie@sha256:969f10190a34052c88492d5632ce3e49c042b59553ed363427235abdf93457d2";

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
      nodeSelector: { "node-role.kubernetes.io/control-plane": "true" },
    },
    bootstrap: { initdb: { dataChecksums: true } },
    enableSuperuserAccess: false,
    imageCatalogRef: {
      apiGroup: "postgresql.cnpg.io",
      kind: "ClusterImageCatalog",
      major: 18,
      name: "postgresql-minimal-trixie",
    },
    instances: 1,
    managed: {
      roles: [
        {
          connectionLimit: 20,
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
          image: { reference: pgTextsearchImage },
          name: "pg-textsearch",
        },
      ],
      shared_preload_libraries: ["pg_textsearch"],
    },
    priorityClassName: "homelab-platform",
    resources: {
      limits: { memory: "2Gi" },
      requests: { cpu: "250m", memory: "1Gi" },
    },
    storage: { size: "20Gi", storageClass: "local-path" },
  },
} as const;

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
                  matchLabels: { "cnpg.io/cluster": clusterName },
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
      concurrencyPolicy: "Forbid",
      failedJobsHistoryLimit: 3,
      job: {
        activeDeadlineSeconds: 3600,
        backoffLimit: 0,
        template: {
          spec: pod(
            container("restore-dump", restoreDrillScript, [
              { mountPath: "/backup", name: "backup", readOnly: true },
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
              backupClaim(true),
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
            ]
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
} satisfies ManifestBundle;
