import { Schema } from "effect";

export const name = "egress-smoke";
export const namespaces = ["sandbox", "work"] as const;
export const deadlineSeconds = 120;
export const probeFile = "egress-smoke.mjs";

export type Namespace = (typeof namespaces)[number];

const podLabels = { app: name };
const encodeManifest = Schema.encodeEffect(
  Schema.fromJsonString(Schema.JsonObject)
);

export const configMap = (namespace: Namespace, probe: string) =>
  encodeManifest({
    apiVersion: "v1",
    data: { [probeFile]: probe },
    kind: "ConfigMap",
    metadata: { name, namespace },
  });

export const job = (namespace: Namespace, lanTarget: string, lanPort: string) =>
  encodeManifest({
    apiVersion: "batch/v1",
    kind: "Job",
    metadata: {
      labels: { ...podLabels, "app.kubernetes.io/part-of": "homelab" },
      name,
      namespace,
    },
    spec: {
      activeDeadlineSeconds: deadlineSeconds,
      backoffLimit: 0,
      template: {
        metadata: { labels: podLabels },
        spec: {
          automountServiceAccountToken: false,
          containers: [
            {
              env: [
                { name: "GITHUB_TOKEN_FILE", value: "/secrets/token" },
                {
                  name: "WORKSPACE_REPOS",
                  value: "https://github.com/gwkline/homelab.git",
                },
                { name: "HOME", value: "/tmp" },
                { name: "EGRESS_SMOKE_LAN_TARGET", value: lanTarget },
                { name: "EGRESS_SMOKE_LAN_PORT", value: lanPort },
                {
                  name: "JOB_COMMAND",
                  value: [
                    "test -d /data/repos/homelab/.git \\",
                    '  || { echo "SMOKE FAIL: repo clone failed" >&2; exit 1; }',
                    `node /smoke/${probeFile}`,
                    "",
                  ].join("\n"),
                },
              ],
              image:
                "ghcr.io/gwkline/homelab/ops@sha256:2b1362230dd7bf2d3d86d4c871d39f5a9b84260fcbd37d91f3e5efe279ca3ee7",
              name: "smoke",
              resources: {
                limits: { cpu: "1", memory: "1Gi" },
                requests: { cpu: "100m", memory: "256Mi" },
              },
              securityContext: {
                allowPrivilegeEscalation: false,
                capabilities: { drop: ["ALL"] },
                runAsNonRoot: true,
                runAsUser: 1000,
              },
              volumeMounts: [
                { mountPath: "/data", name: "data" },
                { mountPath: "/smoke", name: "smoke", readOnly: true },
                { mountPath: "/secrets", name: "github-token", readOnly: true },
              ],
            },
          ],
          restartPolicy: "Never",
          securityContext: { seccompProfile: { type: "RuntimeDefault" } },
          volumes: [
            { emptyDir: { sizeLimit: "1Gi" }, name: "data" },
            { configMap: { name }, name: "smoke" },
            {
              name: "github-token",
              secret: { optional: true, secretName: "github-token" },
            },
          ],
        },
      },
      ttlSecondsAfterFinished: 3600,
    },
  });
