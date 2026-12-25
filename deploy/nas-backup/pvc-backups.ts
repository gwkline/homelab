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
const b2Secret = "pvc-backup-b2";
const passwordSecret = "pvc-backup-restic";
const secretEnv = (name: string, key: string) => ({
  name,
  valueFrom: { secretKeyRef: { key, name: b2Secret } },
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

const job = (
  image: string,
  namespace: string,
  schedule: string,
  claim?: string
): CronJobManifest => ({
  apiVersion: "batch/v1",
  kind: "CronJob",
  metadata: {
    name: claim ? `pvc-backup-${claim}` : "pvc-backup-verify",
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
                args: [claim ? backup : verify],
                command: ["/bin/sh", "-eu", "-c"],
                env: [
                  secretEnv("B2_ACCOUNT_ID", "keyID"),
                  secretEnv("B2_ACCOUNT_KEY", "appKey"),
                  namespace === "work"
                    ? secretEnv("RESTIC_REPOSITORY", "repository")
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
                  ...(claim
                    ? [{ mountPath: "/source", name: "source", readOnly: true }]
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
              { name: "password", secret: { secretName: passwordSecret } },
              { emptyDir: { sizeLimit: "8Gi" }, name: "tmp" },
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
    startingDeadlineSeconds: 14_400,
    successfulJobsHistoryLimit: 2,
  },
});

export const pvcBackupDocuments = (
  image: string
): ManifestBundle["pvc-backups.yaml"] => {
  const [first, ...rest] = Object.entries(pvcBackupClaims).flatMap(
    ([namespace, claims]) => [
      ...(namespace === "email-agent"
        ? []
        : [
            externalSecret(
              b2Secret,
              namespace,
              namespace === "work" ? "work-backup-b2" : "backblaze-b2",
              namespace === "work"
                ? ["keyID", "appKey", "repository"]
                : ["keyID", "appKey"]
            ),
            externalSecret(
              passwordSecret,
              namespace,
              namespace === "work"
                ? "work-backup-restic"
                : "restic-nas-password",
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
    ]
  );
  if (!first) {
    throw new Error("No namespaces configured for PVC backup");
  }
  return [first, ...rest];
};
