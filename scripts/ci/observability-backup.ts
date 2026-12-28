import { RESTIC_IMAGE } from "../../deploy/nas-backup/manifests.ts";
import { dnsEgress, publicInternet } from "./manifest-schema.ts";
import type { ManifestBundle } from "./manifest-schema.ts";

const namespace = "agents";

export const observabilityFailover = {
  terminationGracePeriodSeconds: 30,
  tolerations: ["not-ready", "unreachable"].map((key) => ({
    effect: "NoExecute",
    key: `node.kubernetes.io/${key}`,
    operator: "Exists" as const,
    tolerationSeconds: 30,
  })),
};

const disruptionBudget = (name: string) =>
  ({
    apiVersion: "policy/v1",
    kind: "PodDisruptionBudget",
    metadata: { name, namespace },
    spec: {
      maxUnavailable: 1,
      selector: { matchLabels: { app: name } },
      unhealthyPodEvictionPolicy: "AlwaysAllow",
    },
  }) as const;

const secretEnv = (name: string, secret: string, key: string) => ({
  name,
  valueFrom: { secretKeyRef: { key, name: secret } },
});

const storedSecret = (
  name: string,
  item: string,
  fields: readonly (readonly [secretKey: string, field: string])[]
) =>
  ({
    apiVersion: "external-secrets.io/v1",
    kind: "ExternalSecret",
    metadata: { name, namespace },
    spec: {
      data: fields.map(([secretKey, field]) => ({
        remoteRef: { key: `${item}/${field}` },
        secretKey,
      })),
      refreshInterval: "24h",
      secretStoreRef: { kind: "ClusterSecretStore", name: "onepassword" },
      target: { name },
    },
  }) as const;

const vmPort = 8428;
const vmApi = [
  "api=http://victoriametrics.agents.svc:8428/snapshot",
  'response=$(wget -qO- -T 60 --post-data="" "$api/create")',
  'snapshot=$(printf "%s" "$response" | jq -er \'select(.status == "ok") | .snapshot | select(test("^[0-9A-Za-z-]+$"))\')',
  "cleanup() {",
  "  status=$?",
  '  if ! response=$(wget -qO- -T 60 --post-data="" "$api/delete?snapshot=$snapshot") ||',
  '     ! printf "%s" "$response" | jq -e \'.status == "ok"\' >/dev/null; then',
  '    echo "Could not delete VictoriaMetrics snapshot $snapshot" >&2',
  "    exit 1",
  "  fi",
  '  exit "$status"',
  "}",
  "trap cleanup EXIT",
  "trap 'exit 1' HUP INT TERM",
];

export const observabilityBackup = ({
  name,
  collector,
  schedule,
  user,
}: {
  name: "loki" | "victoriametrics";
  collector: string;
  schedule: string;
  user: number;
}) => {
  const app = `${name}-backup`;
  const labels = { app };
  const b2 = `${app}-b2`;
  const password = `${app}-restic`;
  const vm = name === "victoriametrics";
  const vmSelector = {
    podSelector: { matchLabels: { app: "victoriametrics" } },
  };
  const vmPorts = [{ port: vmPort, protocol: "TCP" as const }];
  // VictoriaMetrics exports relative symlinks to immutable snapshot data on
  // the same PVC. Archive their contents, not links to the source volume.
  const archive = vm
    ? 'tar -chf - -C "/data/snapshots/$snapshot" .'
    : 'tar -cf - -C "/data" --exclude=./lost+found .';
  const backupScript = [
    "set -eu",
    ...(vm ? vmApi : []),
    "restic init 2>/dev/null || true",
    `restic backup --host ${name} --limit-upload 4000 --stdin-from-command --stdin-filename data.tar -- ${archive}`,
    `restic forget --host ${name} --keep-within 90d --prune`,
    "",
  ].join("\n");

  return {
    "backup-cronjob.yaml": [
      {
        apiVersion: "batch/v1",
        kind: "CronJob",
        metadata: { labels, name: app, namespace },
        spec: {
          concurrencyPolicy: "Forbid",
          failedJobsHistoryLimit: 5,
          jobTemplate: {
            spec: {
              activeDeadlineSeconds: 10_800,
              backoffLimit: 2,
              template: {
                metadata: { labels },
                spec: {
                  automountServiceAccountToken: false,
                  containers: [
                    {
                      args: [backupScript],
                      command: ["/bin/sh", "-c"],
                      env: [
                        secretEnv("B2_ACCOUNT_ID", b2, "keyID"),
                        secretEnv("B2_ACCOUNT_KEY", b2, "appKey"),
                        {
                          name: "RESTIC_REPOSITORY",
                          value: `b2:gwkline-homelab-nas:/restic-${name}`,
                        },
                        {
                          name: "RESTIC_PASSWORD_FILE",
                          value: "/etc/restic/password",
                        },
                        { name: "RESTIC_CACHE_DIR", value: "/cache" },
                      ],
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
                        { mountPath: "/cache", name: "cache" },
                        { mountPath: "/data", name: "data", readOnly: true },
                        {
                          mountPath: "/etc/restic",
                          name: "restic-password",
                          readOnly: true,
                        },
                        { mountPath: "/tmp", name: "tmp" },
                      ],
                    },
                  ],
                  restartPolicy: "Never",
                  securityContext: {
                    fsGroup: user,
                    fsGroupChangePolicy: "OnRootMismatch",
                    runAsGroup: user,
                    runAsNonRoot: true,
                    runAsUser: user,
                    seccompProfile: { type: "RuntimeDefault" },
                  },
                  volumes: [
                    { emptyDir: { sizeLimit: "1Gi" }, name: "cache" },
                    {
                      name: "data",
                      persistentVolumeClaim: {
                        claimName: `data-${name}-0`,
                        readOnly: true,
                      },
                    },
                    {
                      name: "restic-password",
                      secret: {
                        items: [{ key: "password", path: "password" }],
                        secretName: password,
                      },
                    },
                    { emptyDir: {}, name: "tmp" },
                  ],
                },
              },
            },
          },
          schedule,
          startingDeadlineSeconds: 60,
          successfulJobsHistoryLimit: 3,
        },
      },
    ],
    "backup-netpol.yaml": [
      {
        apiVersion: "networking.k8s.io/v1",
        kind: "NetworkPolicy",
        metadata: { name: `${app}-egress`, namespace },
        spec: {
          egress: [
            dnsEgress,
            { ports: [{ port: 443, protocol: "TCP" }], to: [publicInternet] },
            ...(vm ? [{ ports: vmPorts, to: [vmSelector] }] : []),
          ],
          podSelector: { matchLabels: labels },
          policyTypes: ["Egress"],
        },
      },
      ...(vm
        ? [
            {
              apiVersion: "networking.k8s.io/v1" as const,
              kind: "NetworkPolicy" as const,
              metadata: { name: "allow-backup-to-victoriametrics", namespace },
              spec: {
                ingress: [
                  {
                    from: [{ podSelector: { matchLabels: labels } }],
                    ports: vmPorts,
                  },
                ],
                ...vmSelector,
                policyTypes: ["Ingress" as const],
              },
            },
          ]
        : []),
    ],
    "backup-secrets.yaml": [
      storedSecret(b2, "backblaze-b2", [
        ["keyID", "key_id"],
        ["appKey", "secret_key"],
      ]),
      storedSecret(password, "restic-nas", [["password", "password"]]),
    ],
    "pdb.yaml": [disruptionBudget(name), disruptionBudget(collector)],
  } satisfies ManifestBundle;
};
