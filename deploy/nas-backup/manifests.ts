import {
  dnsEgress,
  kustomization,
  publicInternet,
} from "../../scripts/ci/manifest-schema.ts";
import type { ManifestBundle } from "../../scripts/ci/manifest-schema.ts";
import { nasOverviewEvidenceAccess } from "../console/overview-evidence-manifests.ts";
import { pvcBackupDocuments } from "./pvc-backups.ts";

// renovate: datasource=docker depName=docker.io/restic/restic
export const RESTIC_IMAGE =
  "docker.io/restic/restic:0.20.0@sha256:93999df80d4ac6cb148e82d2ef1fe6a81996f17ff535e772723538211b31555a";

const name = "nas-backup";
const namespace = "backup";
const app = { app: name };
const b2Secret = "nas-backup-b2";
const resticSecret = "nas-backup-restic";
const retentionFailureExit = 42;

const storedSecret = (
  secret: string,
  item: string,
  fields: readonly (readonly [secretKey: string, field: string])[]
) =>
  ({
    apiVersion: "external-secrets.io/v1",
    kind: "ExternalSecret",
    metadata: { name: secret, namespace },
    spec: {
      data: fields.map(([secretKey, field]) => ({
        remoteRef: { key: `${item}/${field}` },
        secretKey,
      })),
      refreshInterval: "24h",
      secretStoreRef: { kind: "ClusterSecretStore", name: "onepassword" },
      target: { creationPolicy: "Owner", name: secret },
    },
  }) as const;

const b2Env = (env: string, key: string) => ({
  name: env,
  valueFrom: { secretKeyRef: { key, name: b2Secret } },
});

const env = [
  b2Env("B2_ACCOUNT_ID", "keyID"),
  b2Env("B2_ACCOUNT_KEY", "appKey"),
  { name: "RESTIC_REPOSITORY", value: "b2:gwkline-homelab-nas:/restic-nas" },
  { name: "RESTIC_PASSWORD_FILE", value: "/etc/restic/password" },
  { name: "RESTIC_CACHE_DIR", value: "/cache" },
];

const nasMount = { mountPath: "/nas", name: "nas", readOnly: true };
const workMounts = [
  { mountPath: "/cache", name: "cache" },
  { mountPath: "/tmp", name: "tmp" },
  { mountPath: "/etc/restic", name: "restic-password", readOnly: true },
];

const nasVolume = {
  hostPath: { path: "/srv/nas", type: "Directory" },
  name: "nas",
};
const workVolumes = [
  { emptyDir: { sizeLimit: "4Gi" }, name: "cache" },
  { emptyDir: {}, name: "tmp" },
  {
    name: "restic-password",
    secret: {
      items: [{ key: "password", path: "password" }],
      secretName: resticSecret,
    },
  },
];

const resticJob = (
  job: string,
  schedule: string,
  script: readonly string[],
  { deadline = 21_600, mountNas = false, restore = false } = {}
) =>
  ({
    apiVersion: "batch/v1",
    kind: "CronJob",
    metadata: { name: job, namespace },
    spec: {
      concurrencyPolicy: "Forbid",
      failedJobsHistoryLimit: 4,
      jobTemplate: {
        spec: {
          activeDeadlineSeconds: deadline,
          backoffLimit: 2,
          ...(job === name && {
            podFailurePolicy: {
              rules: [
                {
                  action: "FailJob",
                  onExitCodes: {
                    containerName: "restic",
                    operator: "In",
                    values: [retentionFailureExit],
                  },
                } as const,
              ],
            },
          }),
          template: {
            metadata: { labels: app },
            spec: {
              automountServiceAccountToken: false,
              containers: [
                {
                  args: [[...script, ""].join("\n")],
                  command: ["/bin/sh", "-c"],
                  env,
                  image: RESTIC_IMAGE,
                  name: "restic",
                  resources: {
                    limits: { cpu: "2", memory: "1Gi" },
                    requests: { cpu: "100m", memory: "256Mi" },
                  },
                  securityContext: {
                    allowPrivilegeEscalation: false,
                    capabilities: { drop: ["ALL"] },
                    readOnlyRootFilesystem: true,
                  },
                  volumeMounts: [
                    ...(mountNas ? [nasMount] : []),
                    ...workMounts,
                    ...(restore
                      ? [{ mountPath: "/verify", name: "verify" }]
                      : []),
                  ],
                },
              ],
              // /srv/nas exists only on gkline-desktop.
              ...(mountNas && {
                nodeSelector: { "kubernetes.io/hostname": "gkline-desktop" },
              }),
              restartPolicy: "Never",
              securityContext: {
                fsGroup: 1000,
                runAsNonRoot: true,
                runAsUser: 1000,
                seccompProfile: { type: "RuntimeDefault" },
              },
              volumes: [
                ...(mountNas ? [nasVolume] : []),
                ...workVolumes,
                ...(restore
                  ? [{ emptyDir: { sizeLimit: "64Mi" }, name: "verify" }]
                  : []),
              ],
            },
          },
        },
      },
      schedule,
      startingDeadlineSeconds: 21_600,
      successfulJobsHistoryLimit: 4,
    },
  }) as const;

export const manifests = {
  "externalsecret.yaml": [
    storedSecret(b2Secret, "backblaze-b2", [
      ["keyID", "key_id"],
      ["appKey", "secret_key"],
    ]),
    storedSecret(resticSecret, "restic-nas", [["password", "password"]]),
  ],
  "jobs.yaml": [
    resticJob(
      name,
      "30 3 * * 1",
      [
        "set -eu",
        "# 4000 KiB/s ~= 32 Mbps: seeds in ~17h without saturating the",
        "# home uplink that remote sessions also ride.",
        "restic backup /nas --exclude /nas/lost+found --limit-upload 4000 --verbose=1 || {",
        '  echo "NAS backup failed (restic exit $?)" >&2',
        "  exit 1",
        "}",
        'echo "NAS snapshot saved"',
        "restic forget --keep-within 90d --verbose=1 || {",
        '  echo "NAS snapshot saved, but retention failed (restic exit $?)" >&2',
        `  exit ${retentionFailureExit}`,
        "}",
      ],
      { deadline: 86_400, mountNas: true }
    ),
    // Samples 2 GiB of pack data to stay inside the free egress allowance.
    resticJob("nas-backup-verify", "0 4 2 * *", [
      "set -eu",
      "restic --retry-lock=30m check --read-data-subset=2G --verbose=1",
      "restic --retry-lock=30m prune --verbose=1",
    ]),
    resticJob(
      "nas-restore-drill",
      "30 3 * * 4",
      [
        "set -eu",
        "export LC_ALL=C",
        'sample_dir="/nas/files/mac-apple-rescue-2026-12-19/raw-local/Windows-archive/Photos"',
        'restic --retry-lock=30m ls --long --recursive latest "$sample_dir" > /tmp/snapshot.list',
        'snapshot="$(awk \'NR == 1 && $1 == "snapshot" && $2 ~ /^[a-f0-9]+$/ { print $2 }\' /tmp/snapshot.list)"',
        `sample="$(awk -v dir="$sample_dir/" '
          /^-/ && $4 ~ /^[0-9]+$/ && $4 > 0 && $4 <= 8388608 {
            start = index($0, " " dir)
            if (start == 0) next
            path = substr($0, start + 1)
            if (path ~ /^[a-zA-Z0-9_. \\/-]+$/) { print path; exit }
          }
        ' /tmp/snapshot.list)"`,
        '[ -n "$snapshot" ] && [ -n "$sample" ] || { echo "Snapshot contains no eligible NAS sample file"; exit 1; }',
        'restic --retry-lock=30m restore "$snapshot" --include "$sample" --verify --target /verify',
        '[ -s "/verify$sample" ] || { echo "NAS sample was not restored"; exit 1; }',
        'echo "NAS snapshot $snapshot sample successfully restored and verified"',
      ],
      { deadline: 3600, restore: true }
    ),
  ],
  "kustomization.yaml": [
    kustomization({
      labels: [
        { includeSelectors: false, pairs: { "app.kubernetes.io/name": name } },
      ],
      resources: [
        "namespace.yaml",
        "externalsecret.yaml",
        "netpol.yaml",
        "jobs.yaml",
        "pvc-backups.yaml",
        "overview-evidence-rbac.yaml",
      ],
    }),
  ],
  // hostPath volumes are forbidden under baseline and restricted PSA.
  "namespace.yaml": [
    {
      apiVersion: "v1",
      kind: "Namespace",
      metadata: {
        labels: { "pod-security.kubernetes.io/enforce": "privileged" },
        name: namespace,
      },
    },
  ],
  "netpol.yaml": [
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: { name: "default-deny-egress", namespace },
      spec: { podSelector: {}, policyTypes: ["Egress"] },
    },
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: { name: "default-deny-ingress", namespace },
      spec: { podSelector: {}, policyTypes: ["Ingress"] },
    },
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: { name: "nas-backup-egress-public", namespace },
      spec: {
        egress: [
          dnsEgress,
          { ports: [{ port: 443, protocol: "TCP" }], to: [publicInternet] },
        ],
        podSelector: { matchLabels: app },
        policyTypes: ["Egress"],
      },
    },
  ],
  "overview-evidence-rbac.yaml": nasOverviewEvidenceAccess,
  "pvc-backups.yaml": pvcBackupDocuments(RESTIC_IMAGE),
} satisfies ManifestBundle;
