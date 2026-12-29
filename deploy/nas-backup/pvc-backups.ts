import {
  dnsEgress,
  externalSecret,
  publicInternet,
} from "../../scripts/ci/manifest-schema.ts";
import type {
  CronJobManifest,
  ManifestBundle,
} from "../../scripts/ci/manifest-schema.ts";

export const pvcBackupClaims = {
  agents: [
    "data-hermes-0",
    "data-t3code-0",
    "t3state-t3code-0",
    "data-t3code-desktop-0",
    "t3state-t3code-desktop",
    "console-model-feedback",
    "panel-stats",
  ],
  "email-agent": ["email-classifier-state", "email-classifier-neural"],
  work: [
    "data-work-t3code-ssd",
    "t3state-work-t3code-ssd",
    "t3state-work-t3code-0",
    "data-work-t3code-desktop",
    "t3state-work-t3code-desktop",
  ],
} as const;

const app = { app: "pvc-backup" };
const b2Secret = (namespace: string) =>
  namespace === "work" ? "work-backup-b2" : "pvc-backup-b2";
const passwordSecret = (namespace: string) =>
  namespace === "work" ? "work-backup-restic" : "pvc-backup-restic";
const secretEnv = (name: string, key: string, namespace: string) => ({
  name,
  valueFrom: { secretKeyRef: { key, name: b2Secret(namespace) } },
});

const backup = [
  'restic --retry-lock=30m backup --host "$CLAIM" /source --limit-upload 4000',
  'restic --retry-lock=30m forget --host "$CLAIM" --keep-daily 14 --keep-weekly 8',
].join("\n");

const verify = [
  'week="$(date +%V)"',
  'restic --retry-lock=30m check --read-data-subset="$(( (1$week - 100) % 4 + 1 ))/4"',
  "restic --retry-lock=30m prune --max-repack-size 2G",
].join("\n");

export const workVmDrillName = "work-vm-restore-drill";
const workVmDrill = [
  'snapshots="$(restic --retry-lock=30m snapshots --json --host work-docker-vm --latest 1)"',
  'snapshot="$(printf "%s\\n" "$snapshots" | jq -ec \'.[0] // error("no Work VM snapshot")\')"',
  'id="$(printf "%s\\n" "$snapshot" | jq -er .id)"',
  'timestamp="$(printf "%s\\n" "$snapshot" | jq -er \'.time | sub("\\\\.[0-9]+"; "") | fromdateiso8601\')"',
  'age="$(($(date -u +%s) - timestamp))"',
  'if [ "$age" -lt 0 ] || [ "$age" -ge 129600 ]; then echo "Work VM snapshot is not fresh (<36 hours)" >&2; exit 1; fi',
  'image="$(printf "%s\\n" "$snapshot" | jq -er \'.paths | if length == 1 then .[0] | select(endswith("/backup-staging/work-docker-vm.qcow2")) else empty end\')"',
  "restic --retry-lock=30m check --read-data-subset=1/4",
  "set -o pipefail",
  // SIGPIPE from head kills restic before it can release a repository lock.
  'status=0; restic --no-lock dump "$id" "$image" | head -c 512 > /verify/header || status=$?',
  'case "$status" in 0|141) ;; *) exit "$status";; esac',
  'test "$(wc -c < /verify/header)" -eq 512',
  "test \"$(od -An -t x1 -N 4 /verify/header | tr -d '[:space:]')\" = 514649fb",
  'echo "Work VM snapshot and QCOW2 header verified"',
].join("\n");

const job = (
  image: string,
  namespace: string,
  schedule: string,
  claim?: string,
  diskDrill = false
): CronJobManifest => {
  const pvcName = claim ? `pvc-backup-${claim}` : "pvc-backup-verify";
  const pvcScript = claim ? backup : verify;
  return {
    apiVersion: "batch/v1",
    kind: "CronJob",
    metadata: {
      name: diskDrill ? workVmDrillName : pvcName,
      namespace,
    },
    spec: {
      concurrencyPolicy: "Forbid",
      failedJobsHistoryLimit: 3,
      jobTemplate: {
        spec: {
          activeDeadlineSeconds: 43_200,
          backoffLimit: 1,
          template: {
            metadata: { labels: app },
            spec: {
              automountServiceAccountToken: false,
              containers: [
                {
                  args: [diskDrill ? workVmDrill : pvcScript],
                  command: ["/bin/sh", "-eu", "-c"],
                  env: [
                    secretEnv("B2_ACCOUNT_ID", "keyID", namespace),
                    secretEnv("B2_ACCOUNT_KEY", "appKey", namespace),
                    namespace === "work"
                      ? secretEnv("RESTIC_REPOSITORY", "repository", namespace)
                      : {
                          name: "RESTIC_REPOSITORY",
                          value: `b2:gwkline-homelab-nas:/restic-pvc-${namespace}`,
                        },
                    {
                      name: "RESTIC_PASSWORD_FILE",
                      value: "/etc/restic/password",
                    },
                    { name: "RESTIC_CACHE_DIR", value: "/tmp/cache" },
                    ...(claim ? [{ name: "CLAIM", value: claim }] : []),
                  ],
                  image,
                  name: "restic",
                  resources: {
                    limits: { memory: "2Gi" },
                    requests: { cpu: "100m", memory: "256Mi" },
                  },
                  securityContext: {
                    allowPrivilegeEscalation: false,
                    capabilities: { drop: ["ALL"] },
                    readOnlyRootFilesystem: true,
                  },
                  volumeMounts: [
                    {
                      mountPath: "/etc/restic",
                      name: "password",
                      readOnly: true,
                    },
                    { mountPath: "/tmp", name: "tmp" },
                    ...(diskDrill
                      ? [{ mountPath: "/verify", name: "verify" }]
                      : []),
                    ...(claim
                      ? [
                          {
                            mountPath: "/source",
                            name: "source",
                            readOnly: true,
                          },
                        ]
                      : []),
                  ],
                },
              ],
              restartPolicy: "Never",
              securityContext: {
                fsGroup: 1000,
                runAsGroup: 1000,
                runAsNonRoot: true,
                runAsUser: 1000,
                seccompProfile: { type: "RuntimeDefault" },
              },
              volumes: [
                {
                  name: "password",
                  secret: { secretName: passwordSecret(namespace) },
                },
                { emptyDir: { sizeLimit: "8Gi" }, name: "tmp" },
                ...(diskDrill
                  ? [{ emptyDir: { sizeLimit: "1Mi" }, name: "verify" }]
                  : []),
                ...(claim
                  ? [
                      {
                        name: "source",
                        persistentVolumeClaim: {
                          claimName: claim,
                          readOnly: true,
                        },
                      },
                    ]
                  : []),
              ],
            },
          },
          ttlSecondsAfterFinished: 1_209_600,
        },
      },
      schedule,
      startingDeadlineSeconds: diskDrill ? 21_600 : 14_400,
      successfulJobsHistoryLimit: 2,
    },
  };
};

export const pvcBackupDocuments = (
  image: string
): ManifestBundle["pvc-backups.yaml"] => {
  const [first, ...rest] = Object.entries(pvcBackupClaims).flatMap(
    ([namespace, claims]) => [
      ...(namespace === "email-agent"
        ? []
        : [
            externalSecret(
              b2Secret(namespace),
              namespace,
              namespace === "work" ? "work-backup-b2" : "backblaze-b2",
              namespace === "work"
                ? ["keyID", "appKey", "repository"]
                : [
                    ["keyID", "key_id"],
                    ["appKey", "secret_key"],
                  ]
            ),
            externalSecret(
              passwordSecret(namespace),
              namespace,
              namespace === "work" ? "work-backup-restic" : "restic-nas",
              ["password"]
            ),
          ]),
      {
        apiVersion: "networking.k8s.io/v1",
        kind: "NetworkPolicy",
        metadata: { name: "allow-pvc-backup-egress", namespace },
        spec: {
          egress: [
            dnsEgress,
            { ports: [{ port: 443, protocol: "TCP" }], to: [publicInternet] },
          ],
          podSelector: { matchLabels: app },
          policyTypes: ["Egress"],
        },
      } as const,
      ...claims.map((claim, index) =>
        job(image, namespace, `${index * 7} 1 * * *`, claim)
      ),
      job(image, namespace, "0 16 * * 6"),
      ...(namespace === "work"
        ? [job(image, namespace, "30 4 * * *", undefined, true)]
        : []),
    ]
  );
  if (!first) {
    throw new Error("No namespaces configured for PVC backup");
  }
  return [first, ...rest];
};
