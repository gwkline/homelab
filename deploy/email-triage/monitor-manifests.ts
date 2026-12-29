import { readFileSync } from "node:fs";

import type { ManifestBundle } from "../../scripts/ci/manifest-schema.ts";

export const monitorName = "email-triage-health";
export const monitorPort = 9100;
const monitor = { app: monitorName };
const metadata = { name: monitorName, namespace: "agents" };

export const monitorManifests = (claimName: string, mountPath: string) =>
  ({
    "health.yaml": [
      {
        apiVersion: "v1",
        data: {
          "health-exporter.ts": readFileSync(
            new URL("health-exporter.ts", import.meta.url),
            "utf-8"
          ),
        },
        kind: "ConfigMap",
        metadata,
      },
      {
        apiVersion: "apps/v1",
        kind: "Deployment",
        metadata,
        spec: {
          replicas: 1,
          selector: { matchLabels: monitor },
          strategy: { type: "Recreate" },
          template: {
            metadata: { labels: monitor },
            spec: {
              automountServiceAccountToken: false,
              containers: [
                {
                  command: ["node", "/exporter/health-exporter.ts"],
                  image:
                    "node:24.22.3-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54",
                  name: "exporter",
                  ports: [{ containerPort: monitorPort, name: "metrics" }],
                  readinessProbe: {
                    httpGet: { path: "/metrics", port: "metrics" },
                  },
                  resources: {
                    limits: { memory: "64Mi" },
                    requests: { cpu: "10m", memory: "32Mi" },
                  },
                  securityContext: {
                    allowPrivilegeEscalation: false,
                    capabilities: { drop: ["ALL"] },
                    readOnlyRootFilesystem: true,
                    runAsGroup: 1000,
                    runAsNonRoot: true,
                    runAsUser: 1000,
                  },
                  volumeMounts: [
                    {
                      mountPath: "/exporter",
                      name: "exporter",
                      readOnly: true,
                    },
                    { mountPath, name: "state", readOnly: true },
                  ],
                },
              ],
              enableServiceLinks: false,
              securityContext: { seccompProfile: { type: "RuntimeDefault" } },
              volumes: [
                { configMap: { name: monitorName }, name: "exporter" },
                {
                  name: "state",
                  persistentVolumeClaim: { claimName, readOnly: true },
                },
              ],
            },
          },
        },
      },
      {
        apiVersion: "v1",
        kind: "Service",
        metadata,
        spec: {
          ports: [
            { name: "metrics", port: monitorPort, targetPort: "metrics" },
          ],
          selector: monitor,
        },
      },
      {
        apiVersion: "networking.k8s.io/v1",
        kind: "NetworkPolicy",
        metadata,
        spec: {
          egress: [],
          ingress: [
            {
              from: [
                { podSelector: { matchLabels: { app: "victoriametrics" } } },
              ],
              ports: [{ port: monitorPort, protocol: "TCP" }],
            },
          ],
          podSelector: { matchLabels: monitor },
          policyTypes: ["Ingress", "Egress"],
        },
      },
    ],
  }) satisfies ManifestBundle;
