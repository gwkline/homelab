import {
  dnsEgress,
  kustomization,
  publicInternet,
} from "../../scripts/ci/manifest-schema.ts";
import type {
  CronJobManifest,
  ManifestBundle,
} from "../../scripts/ci/manifest-schema.ts";
import { photosOverviewEvidenceAccess } from "../console/overview-evidence-manifests.ts";
import { RESTIC_IMAGE } from "../nas-backup/manifests.ts";

// renovate: datasource=docker depName=docker.io/valkey/valkey
export const valkeyImage =
  "docker.io/valkey/valkey:9@sha256:3add1a336a920ea54770a001ab6feb3da5fceea96a40373a3a2cd469b815f0b7";

// renovate: datasource=docker depName=ghcr.io/immich-app/immich-server
export const immichServerImage =
  "ghcr.io/immich-app/immich-server:v4.0.0@sha256:88829492f94adbfd74200408039fb0be870ebeff1c374976a55a8bfdc7f90ed0";

// renovate: datasource=docker depName=ghcr.io/immich-app/immich-machine-learning
export const immichMachineLearningImage =
  "ghcr.io/immich-app/immich-machine-learning:v4.0.0-cuda@sha256:32c589803e46cfbc8bab0994e4974a6d3266e79abf65c4ae7394d5efd58128d8";

// renovate: datasource=docker depName=ghcr.io/immich-app/postgres
export const immichPostgresImage =
  "ghcr.io/immich-app/postgres:19-vectorchord1.5.0@sha256:a1c18549fff597b92a7b7dbe25aac3f0a284195b2ca49d89a5fb15a1a226e0c3";

const backupName = "photos-backup";
const drillName = "photos-restore-drill";
const backupLabels = (name: string) => ({ "app.kubernetes.io/name": name });
const b2Secret = "photos-backup-b2";
const passwordSecret = "photos-backup-restic";
const secretEnv = (name: string, secret: string, key: string) => ({
  name,
  valueFrom: { secretKeyRef: { key, name: secret } },
});
const publicHttps = {
  ports: [{ port: 443, protocol: "TCP" }],
  to: [publicInternet],
} as const;
const dbPorts = [{ port: 5432, protocol: "TCP" }] as const;
const dbSelector = { matchLabels: { app: "immich-db" } };

const dumpScript = `umask 027
pg_dump --format=custom --no-owner --no-privileges --file=/staging/immich.dump
[ -s /staging/immich.dump ] || { echo "Photos database dump is empty"; exit 1; }
chmod 640 /staging/immich.dump
`;

const uploadScript = `restic --retry-lock=30m backup --json --host photos --limit-upload 4000 /staging/immich.dump /media > /tmp/backup.json || exit $?
snapshot="$(jq -er 'select(.message_type == "summary") | .snapshot_id | strings | select(test("^[a-f0-9]{64}$"))' /tmp/backup.json)"
restic --retry-lock=30m tag --add complete "$snapshot"
restic --retry-lock=30m forget --host photos --group-by host,paths,tags --keep-daily 14 --keep-weekly 8 --prune
`;

const fetchScript = String.raw`export LC_ALL=C
snapshots="$(restic --retry-lock=30m snapshots --json --host photos --tag complete --latest 1)"
snapshot="$(printf '%s\n' "$snapshots" | jq -er '.[0].id // error("No completed Photos snapshot")')"
restic --retry-lock=30m ls --long --recursive "$snapshot" /media > /tmp/snapshot.list
sample="$(awk '
  /^-/ && $4 ~ /^[0-9]+$/ && $4 > 0 && $4 <= 8388608 {
    start = index($0, " /media/")
    if (start == 0) next
    path = substr($0, start + 1)
    if (path ~ /^[a-zA-Z0-9_. \/-]+$/ && path !~ /\/\./) { print path; exit }
  }
' /tmp/snapshot.list)"
[ -n "$sample" ] || { echo "Snapshot contains no eligible Photos sample file"; exit 1; }
restic --retry-lock=30m restore "$snapshot" --include /staging/immich.dump --verify --target /verify/db
[ -s /verify/db/staging/immich.dump ] || { echo "Photos database dump was not restored"; exit 1; }
restic --retry-lock=30m restore "$snapshot" --include "$sample" --verify --target /verify/media
[ -s "/verify/media$sample" ] || { echo "Photos sample was not restored"; exit 1; }
`;

const verifyScript = `dump=/verify/db/staging/immich.dump
[ -s "$dump" ] || { echo "No completed offsite Photos dump found"; exit 1; }
export PGHOST=/tmp/socket PGUSER=postgres
mkdir -m 700 "$PGHOST"
initdb --pgdata=/tmp/restore --auth=trust --username="$PGUSER" >/dev/null
cat >> /tmp/restore/postgresql.conf <<'CONF'
listen_addresses = ''
unix_socket_directories = '/tmp/socket'
shared_preload_libraries = 'vchord'
shared_buffers = '64MB'
CONF
trap 'pg_ctl --pgdata=/tmp/restore --mode=immediate --wait stop >/dev/null || true' EXIT
pg_ctl --pgdata=/tmp/restore --log=/tmp/restore.log --wait start
createdb immich_restore
pg_restore --exit-on-error --no-owner --no-privileges --dbname=immich_restore "$dump"
tables="$(psql --no-psqlrc --dbname=immich_restore --set=ON_ERROR_STOP=1 --tuples-only --no-align --command="SELECT count(*) FROM pg_tables WHERE schemaname = 'public'")"
[ "$tables" -gt 0 ] || { echo "Restored Photos database has no public tables"; exit 1; }
echo "Photos database and media sample restore verified"
`;

type BackupPod =
  CronJobManifest["spec"]["jobTemplate"]["spec"]["template"]["spec"];
type BackupContainer = BackupPod["containers"][number];

const backupContainerSecurity = {
  allowPrivilegeEscalation: false,
  capabilities: { drop: ["ALL"] },
  readOnlyRootFilesystem: true,
} as const;

const checkMedia = {
  command: ["node", "/etc/immich/check-media.mjs", "/volume"],
  env: [
    {
      name: "PHOTOS_VOLUME_ID",
      valueFrom: { configMapKeyRef: { key: "id", name: "photos-volume" } },
    },
  ],
  image: immichServerImage,
  name: "check-media",
  resources: {
    limits: { cpu: "250m", memory: "128Mi" },
    requests: { cpu: "10m", memory: "32Mi" },
  },
  securityContext: backupContainerSecurity,
  volumeMounts: [
    { mountPath: "/volume", name: "media", readOnly: true },
    { mountPath: "/etc/immich", name: "settings", readOnly: true },
  ],
} as const;
const settingsVolume = {
  configMap: { name: "photos-settings" },
  name: "settings",
};

const backupContainer = (
  name: string,
  image: string,
  script: string,
  volumeMounts: NonNullable<BackupContainer["volumeMounts"]>,
  env?: BackupContainer["env"]
): BackupContainer => ({
  args: [script],
  command: ["/bin/sh", "-eu", "-c"],
  ...(env && { env }),
  image,
  name,
  resources: {
    limits: { memory: "2Gi" },
    requests: { cpu: "100m", memory: "256Mi" },
  },
  securityContext: backupContainerSecurity,
  volumeMounts,
});

const tmpMount = { mountPath: "/tmp", name: "tmp" };
const passwordMount = {
  mountPath: "/etc/restic",
  name: "restic-password",
  readOnly: true,
};
const passwordVolume = {
  name: "restic-password",
  secret: { secretName: passwordSecret },
};
const resticEnv = [
  secretEnv("B2_ACCOUNT_ID", b2Secret, "keyID"),
  secretEnv("B2_ACCOUNT_KEY", b2Secret, "appKey"),
  secretEnv("RESTIC_REPOSITORY", b2Secret, "repository"),
  { name: "RESTIC_PASSWORD_FILE", value: "/etc/restic/password" },
  { name: "RESTIC_CACHE_DIR", value: "/tmp/restic-cache" },
];

const photoBackupJob = (
  name: string,
  schedule: string,
  activeDeadlineSeconds: number,
  containers: BackupPod["containers"],
  initContainers: NonNullable<BackupPod["initContainers"]>,
  volumes: NonNullable<BackupPod["volumes"]>
): CronJobManifest => ({
  apiVersion: "batch/v1",
  kind: "CronJob",
  metadata: { name, namespace: "photos" },
  spec: {
    concurrencyPolicy: "Forbid",
    failedJobsHistoryLimit: 3,
    jobTemplate: {
      spec: {
        activeDeadlineSeconds,
        backoffLimit: 1,
        template: {
          metadata: { labels: backupLabels(name) },
          spec: {
            automountServiceAccountToken: false,
            containers,
            initContainers,
            restartPolicy: "Never",
            securityContext: {
              fsGroup: 1000,
              fsGroupChangePolicy: "OnRootMismatch",
              runAsGroup: 1000,
              runAsNonRoot: true,
              runAsUser: 1000,
              seccompProfile: { type: "RuntimeDefault" },
            },
            volumes,
          },
        },
      },
    },
    schedule,
    startingDeadlineSeconds: 21_600,
    successfulJobsHistoryLimit: 2,
    suspend: true,
  },
});

const stagingMount = { mountPath: "/staging", name: "staging" };
const verifyDbMount = { mountPath: "/verify/db", name: "verify-db" };

export const manifests = {
  "backup.yaml": [
    photoBackupJob(
      backupName,
      "15 2 * * *",
      86_400,
      [
        backupContainer(
          "restic",
          RESTIC_IMAGE,
          uploadScript,
          [
            {
              mountPath: "/media",
              name: "media",
              readOnly: true,
              subPath: "library",
            },
            { ...stagingMount, readOnly: true },
            tmpMount,
            passwordMount,
          ],
          resticEnv
        ),
      ],
      [
        checkMedia,
        backupContainer(
          "dump-db",
          immichPostgresImage,
          dumpScript,
          [stagingMount, tmpMount],
          [
            { name: "PGHOST", value: "immich-db.photos.svc.cluster.local" },
            { name: "PGPORT", value: "5432" },
            { name: "PGDATABASE", value: "immich" },
            { name: "PGUSER", value: "immich_app" },
            secretEnv("PGPASSWORD", "photos-server", "database-password"),
          ]
        ),
      ],
      [
        {
          name: "media",
          persistentVolumeClaim: { claimName: "photos-media", readOnly: true },
        },
        { emptyDir: { sizeLimit: "8Gi" }, name: "staging" },
        { emptyDir: { sizeLimit: "4Gi" }, name: "tmp" },
        passwordVolume,
        settingsVolume,
      ]
    ),
    photoBackupJob(
      drillName,
      "30 4 * * 0",
      21_600,
      [
        {
          ...backupContainer("verify-db", immichPostgresImage, verifyScript, [
            { ...verifyDbMount, readOnly: true },
            tmpMount,
          ]),
          securityContext: {
            ...backupContainerSecurity,
            runAsUser: 999,
          },
        },
      ],
      [
        backupContainer(
          "fetch-backup",
          RESTIC_IMAGE,
          fetchScript,
          [
            verifyDbMount,
            { mountPath: "/verify/media", name: "verify-media" },
            tmpMount,
            passwordMount,
          ],
          resticEnv
        ),
      ],
      [
        { emptyDir: { sizeLimit: "8Gi" }, name: "verify-db" },
        { emptyDir: { sizeLimit: "64Mi" }, name: "verify-media" },
        { emptyDir: { sizeLimit: "25Gi" }, name: "tmp" },
        passwordVolume,
      ]
    ),
  ],
  "kustomization.yaml": [
    kustomization({
      configMapGenerator: [
        {
          files: ["config.json", "check-media.mjs"],
          name: "photos-settings",
          namespace: "photos",
        },
      ],
      resources: [
        "namespace.yaml",
        "services.yaml",
        "networkpolicy.yaml",
        "workloads.yaml",
        "backup.yaml",
      ],
    }),
  ],
  "namespace.yaml": [
    {
      apiVersion: "v1",
      kind: "Namespace",
      metadata: {
        labels: {
          "pod-security.kubernetes.io/audit": "restricted",
          "pod-security.kubernetes.io/enforce": "restricted",
          "pod-security.kubernetes.io/enforce-version": "latest",
          "pod-security.kubernetes.io/warn": "restricted",
          "policy.sigstore.dev/include": "true",
        },
        name: "photos",
      },
    },
    {
      apiVersion: "v1",
      automountServiceAccountToken: false,
      kind: "ServiceAccount",
      metadata: {
        name: "default",
        namespace: "photos",
      },
    },
  ],
  "networkpolicy.yaml": [
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: {
        name: "default-deny",
        namespace: "photos",
      },
      spec: {
        podSelector: {},
        policyTypes: ["Ingress", "Egress"],
      },
    },
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: {
        name: "server-dependencies",
        namespace: "photos",
      },
      spec: {
        egress: [
          {
            ports: [
              {
                port: 5432,
                protocol: "TCP",
              },
            ],
            to: [
              {
                podSelector: {
                  matchLabels: {
                    app: "immich-db",
                  },
                },
              },
            ],
          },
          {
            ports: [{ port: 3003, protocol: "TCP" }],
            to: [
              {
                podSelector: {
                  matchLabels: { app: "immich-machine-learning" },
                },
              },
            ],
          },
          {
            ports: [
              {
                port: 6379,
                protocol: "TCP",
              },
            ],
            to: [
              {
                podSelector: {
                  matchLabels: {
                    app: "immich-cache",
                  },
                },
              },
            ],
          },
          dnsEgress,
        ],
        podSelector: {
          matchLabels: {
            app: "immich-server",
          },
        },
        policyTypes: ["Egress"],
      },
    },
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: {
        name: "server-to-db",
        namespace: "photos",
      },
      spec: {
        ingress: [
          {
            from: [
              {
                podSelector: {
                  matchLabels: {
                    app: "immich-server",
                  },
                },
              },
            ],
            ports: [
              {
                port: 5432,
                protocol: "TCP",
              },
            ],
          },
        ],
        podSelector: {
          matchLabels: {
            app: "immich-db",
          },
        },
        policyTypes: ["Ingress"],
      },
    },
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: {
        name: "server-to-cache",
        namespace: "photos",
      },
      spec: {
        ingress: [
          {
            from: [
              {
                podSelector: {
                  matchLabels: {
                    app: "immich-server",
                  },
                },
              },
            ],
            ports: [
              {
                port: 6379,
                protocol: "TCP",
              },
            ],
          },
        ],
        podSelector: {
          matchLabels: {
            app: "immich-cache",
          },
        },
        policyTypes: ["Ingress"],
      },
    },
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: { name: "server-to-machine-learning", namespace: "photos" },
      spec: {
        ingress: [
          {
            from: [{ podSelector: { matchLabels: { app: "immich-server" } } }],
            ports: [{ port: 3003, protocol: "TCP" }],
          },
        ],
        podSelector: { matchLabels: { app: "immich-machine-learning" } },
        policyTypes: ["Ingress"],
      },
    },
    // Models are fetched from Hugging Face on first use after each pod start.
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: { name: "machine-learning-models", namespace: "photos" },
      spec: {
        egress: [dnsEgress, publicHttps],
        podSelector: { matchLabels: { app: "immich-machine-learning" } },
        policyTypes: ["Egress"],
      },
    },
    ...[backupName, drillName].map(
      (name) =>
        ({
          apiVersion: "networking.k8s.io/v1",
          kind: "NetworkPolicy",
          metadata: { name: `${name}-egress`, namespace: "photos" },
          spec: {
            egress: [
              ...(name === backupName
                ? [{ ports: dbPorts, to: [{ podSelector: dbSelector }] }]
                : []),
              dnsEgress,
              publicHttps,
            ],
            podSelector: { matchLabels: backupLabels(name) },
            policyTypes: ["Egress"],
          },
        }) as const
    ),
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: { name: "backup-to-db", namespace: "photos" },
      spec: {
        ingress: [
          {
            from: [{ podSelector: { matchLabels: backupLabels(backupName) } }],
            ports: dbPorts,
          },
        ],
        podSelector: dbSelector,
        policyTypes: ["Ingress"],
      },
    },
  ],
  "overview-evidence-rbac.yaml": photosOverviewEvidenceAccess,
  "services.yaml": [
    {
      apiVersion: "v1",
      kind: "Service",
      metadata: {
        name: "immich-server",
        namespace: "photos",
      },
      spec: {
        ports: [
          {
            name: "server",
            port: 2283,
            protocol: "TCP",
            targetPort: 2283,
          },
        ],
        selector: {
          app: "immich-server",
        },
        type: "ClusterIP",
      },
    },
    {
      apiVersion: "v1",
      kind: "Service",
      metadata: {
        name: "immich-db",
        namespace: "photos",
      },
      spec: {
        ports: [
          {
            name: "db",
            port: 5432,
            protocol: "TCP",
            targetPort: 5432,
          },
        ],
        selector: {
          app: "immich-db",
        },
        type: "ClusterIP",
      },
    },
    {
      apiVersion: "v1",
      kind: "Service",
      metadata: {
        name: "immich-cache",
        namespace: "photos",
      },
      spec: {
        ports: [
          {
            name: "cache",
            port: 6379,
            protocol: "TCP",
            targetPort: 6379,
          },
        ],
        selector: {
          app: "immich-cache",
        },
        type: "ClusterIP",
      },
    },
    {
      apiVersion: "v1",
      kind: "Service",
      metadata: { name: "immich-machine-learning", namespace: "photos" },
      spec: {
        ports: [
          {
            name: "machine-learning",
            port: 3003,
            protocol: "TCP",
            targetPort: 3003,
          },
        ],
        selector: { app: "immich-machine-learning" },
        type: "ClusterIP",
      },
    },
  ],
  "workloads.yaml": [
    {
      apiVersion: "apps/v1",
      kind: "Deployment",
      metadata: {
        labels: {
          "app.kubernetes.io/name": "immich-server",
        },
        name: "immich-server",
        namespace: "photos",
      },
      spec: {
        replicas: 0,
        selector: {
          matchLabels: {
            app: "immich-server",
          },
        },
        strategy: {
          type: "Recreate",
        },
        template: {
          metadata: {
            labels: {
              app: "immich-server",
            },
          },
          spec: {
            automountServiceAccountToken: false,
            containers: [
              {
                env: [
                  {
                    name: "DB_HOSTNAME",
                    value: "immich-db",
                  },
                  {
                    name: "DB_DATABASE_NAME",
                    value: "immich",
                  },
                  {
                    name: "DB_USERNAME",
                    value: "immich_app",
                  },
                  {
                    name: "DB_VECTOR_EXTENSION",
                    value: "vectorchord",
                  },
                  {
                    name: "DB_PASSWORD",
                    valueFrom: {
                      secretKeyRef: {
                        key: "database-password",
                        name: "photos-server",
                      },
                    },
                  },
                  {
                    name: "REDIS_HOSTNAME",
                    value: "immich-cache",
                  },
                  {
                    name: "REDIS_PASSWORD",
                    valueFrom: {
                      secretKeyRef: {
                        key: "cache-password",
                        name: "photos-server",
                      },
                    },
                  },
                  {
                    name: "IMMICH_CONFIG_FILE",
                    value: "/etc/immich/config.json",
                  },
                ],
                image: immichServerImage,
                name: "immich-server",
                ports: [
                  {
                    containerPort: 2283,
                    name: "server",
                  },
                ],
                readinessProbe: {
                  periodSeconds: 10,
                  tcpSocket: {
                    port: 2283,
                  },
                },
                resources: {
                  limits: {
                    cpu: "3",
                    "ephemeral-storage": "3Gi",
                    memory: "4Gi",
                  },
                  requests: {
                    cpu: "100m",
                    "ephemeral-storage": "128Mi",
                    memory: "1Gi",
                  },
                },
                securityContext: {
                  allowPrivilegeEscalation: false,
                  capabilities: {
                    drop: ["ALL"],
                  },
                },
                volumeMounts: [
                  {
                    mountPath: "/data",
                    name: "media",
                    subPath: "library",
                  },
                  {
                    mountPath: "/cache",
                    name: "scratch",
                  },
                  {
                    mountPath: "/etc/immich",
                    name: "settings",
                    readOnly: true,
                  },
                ],
              },
            ],
            enableServiceLinks: false,
            initContainers: [checkMedia],
            securityContext: {
              runAsGroup: 1000,
              runAsNonRoot: true,
              runAsUser: 1000,
              seccompProfile: {
                type: "RuntimeDefault",
              },
            },
            terminationGracePeriodSeconds: 60,
            volumes: [
              {
                name: "media",
                persistentVolumeClaim: {
                  claimName: "photos-media",
                },
              },
              {
                emptyDir: {
                  sizeLimit: "2Gi",
                },
                name: "scratch",
              },
              settingsVolume,
            ],
          },
        },
      },
    },
    {
      apiVersion: "apps/v1",
      kind: "Deployment",
      metadata: {
        labels: {
          "app.kubernetes.io/name": "immich-db",
        },
        name: "immich-db",
        namespace: "photos",
      },
      spec: {
        replicas: 0,
        selector: {
          matchLabels: {
            app: "immich-db",
          },
        },
        strategy: {
          type: "Recreate",
        },
        template: {
          metadata: {
            labels: {
              app: "immich-db",
            },
          },
          spec: {
            automountServiceAccountToken: false,
            containers: [
              {
                env: [
                  {
                    name: "POSTGRES_USER",
                    value: "postgres",
                  },
                  {
                    name: "POSTGRES_DB",
                    value: "immich",
                  },
                  {
                    name: "POSTGRES_INITDB_ARGS",
                    value: "--data-checksums",
                  },
                  {
                    name: "PGDATA",
                    value: "/var/lib/postgresql/19/docker",
                  },
                  {
                    name: "POSTGRES_PASSWORD",
                    valueFrom: {
                      secretKeyRef: {
                        key: "password",
                        name: "photos-db-bootstrap",
                      },
                    },
                  },
                ],
                image: immichPostgresImage,
                name: "immich-db",
                ports: [
                  {
                    containerPort: 5432,
                    name: "db",
                  },
                ],
                readinessProbe: {
                  periodSeconds: 10,
                  tcpSocket: {
                    port: 5432,
                  },
                },
                resources: {
                  limits: {
                    cpu: "2",
                    "ephemeral-storage": "1Gi",
                    memory: "4Gi",
                  },
                  requests: {
                    cpu: "100m",
                    "ephemeral-storage": "128Mi",
                    memory: "2Gi",
                  },
                },
                securityContext: {
                  allowPrivilegeEscalation: false,
                  capabilities: {
                    drop: ["ALL"],
                  },
                },
                volumeMounts: [
                  {
                    mountPath: "/var/lib/postgresql",
                    name: "database",
                  },
                  {
                    mountPath: "/dev/shm",
                    name: "shared-memory",
                  },
                ],
              },
            ],
            enableServiceLinks: false,
            securityContext: {
              fsGroup: 1000,
              fsGroupChangePolicy: "OnRootMismatch",
              runAsGroup: 1000,
              runAsNonRoot: true,
              runAsUser: 1000,
              seccompProfile: {
                type: "RuntimeDefault",
              },
            },
            terminationGracePeriodSeconds: 60,
            volumes: [
              {
                name: "database",
                persistentVolumeClaim: {
                  claimName: "photos-db",
                },
              },
              {
                emptyDir: {
                  medium: "Memory",
                  sizeLimit: "128Mi",
                },
                name: "shared-memory",
              },
            ],
          },
        },
      },
    },
    {
      apiVersion: "apps/v1",
      kind: "Deployment",
      metadata: {
        labels: {
          "app.kubernetes.io/name": "immich-cache",
        },
        name: "immich-cache",
        namespace: "photos",
      },
      spec: {
        replicas: 0,
        selector: {
          matchLabels: {
            app: "immich-cache",
          },
        },
        strategy: {
          type: "Recreate",
        },
        template: {
          metadata: {
            labels: {
              app: "immich-cache",
            },
          },
          spec: {
            automountServiceAccountToken: false,
            containers: [
              {
                args: [
                  "valkey-server",
                  "--aclfile",
                  "/etc/valkey/users.acl",
                  "--appendonly",
                  "yes",
                  "--maxmemory-policy",
                  "noeviction",
                ],
                image: valkeyImage,
                name: "immich-cache",
                ports: [
                  {
                    containerPort: 6379,
                    name: "cache",
                  },
                ],
                readinessProbe: {
                  periodSeconds: 10,
                  tcpSocket: {
                    port: 6379,
                  },
                },
                resources: {
                  limits: {
                    cpu: "1",
                    "ephemeral-storage": "512Mi",
                    memory: "512Mi",
                  },
                  requests: {
                    cpu: "100m",
                    "ephemeral-storage": "128Mi",
                    memory: "128Mi",
                  },
                },
                securityContext: {
                  allowPrivilegeEscalation: false,
                  capabilities: {
                    drop: ["ALL"],
                  },
                },
                volumeMounts: [
                  {
                    mountPath: "/data",
                    name: "queue",
                  },
                  {
                    mountPath: "/etc/valkey",
                    name: "acl",
                    readOnly: true,
                  },
                ],
              },
            ],
            enableServiceLinks: false,
            securityContext: {
              fsGroup: 1000,
              fsGroupChangePolicy: "OnRootMismatch",
              runAsGroup: 1000,
              runAsNonRoot: true,
              runAsUser: 1000,
              seccompProfile: {
                type: "RuntimeDefault",
              },
            },
            terminationGracePeriodSeconds: 60,
            volumes: [
              {
                name: "queue",
                persistentVolumeClaim: {
                  claimName: "photos-queue",
                },
              },
              {
                name: "acl",
                secret: {
                  defaultMode: 288,
                  secretName: "photos-cache",
                },
              },
            ],
          },
        },
      },
    },
    {
      apiVersion: "apps/v1",
      kind: "Deployment",
      metadata: {
        labels: { "app.kubernetes.io/name": "immich-machine-learning" },
        name: "immich-machine-learning",
        namespace: "photos",
      },
      spec: {
        replicas: 0,
        selector: { matchLabels: { app: "immich-machine-learning" } },
        strategy: { type: "Recreate" },
        template: {
          metadata: { labels: { app: "immich-machine-learning" } },
          spec: {
            automountServiceAccountToken: false,
            containers: [
              {
                image: immichMachineLearningImage,
                name: "immich-machine-learning",
                ports: [{ containerPort: 3003, name: "ml" }],
                readinessProbe: {
                  periodSeconds: 10,
                  tcpSocket: { port: 3003 },
                },
                resources: {
                  limits: {
                    cpu: "8",
                    "ephemeral-storage": "10Gi",
                    memory: "8Gi",
                  },
                  requests: {
                    cpu: "500m",
                    "ephemeral-storage": "2Gi",
                    memory: "2Gi",
                  },
                },
                securityContext: {
                  allowPrivilegeEscalation: false,
                  capabilities: { drop: ["ALL"] },
                },
                volumeMounts: [{ mountPath: "/cache", name: "models" }],
              },
            ],
            enableServiceLinks: false,
            // No device plugin: the image's NVIDIA_VISIBLE_DEVICES grants the GPU.
            nodeSelector: { "kubernetes.io/hostname": "gkline-desktop" },
            runtimeClassName: "nvidia",
            securityContext: {
              fsGroup: 1000,
              fsGroupChangePolicy: "OnRootMismatch",
              runAsGroup: 1000,
              runAsNonRoot: true,
              runAsUser: 1000,
              seccompProfile: { type: "RuntimeDefault" },
            },
            terminationGracePeriodSeconds: 60,
            volumes: [{ emptyDir: { sizeLimit: "8Gi" }, name: "models" }],
          },
        },
      },
    },
  ],
} satisfies ManifestBundle;
