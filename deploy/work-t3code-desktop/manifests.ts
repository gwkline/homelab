import { agentBoard } from "../../apps/console-board/listeners.ts";
import { kustomization } from "../../scripts/ci/manifest-schema.ts";
import type { ManifestBundle } from "../../scripts/ci/manifest-schema.ts";

export const manifests = {
  "endpoint.yaml": [
    {
      apiVersion: "v1",
      data: { host: "10.42.1.1" },
      kind: "ConfigMap",
      metadata: { name: "work-docker-desktop-endpoint", namespace: "work" },
    },
  ],
  "kustomization.yaml": [
    kustomization({
      configMapGenerator: [
        {
          files: ["work-vm=work-vm-client.mjs"],
          name: "work-desktop-vm-cli",
          namespace: "work",
          options: { disableNameSuffixHash: true },
        },
      ],
      labels: [
        {
          includeSelectors: false,
          pairs: { "app.kubernetes.io/name": "work-t3code-desktop" },
        },
      ],
      resources: [
        "statefulset.yaml",
        "endpoint.yaml",
        "pvc.yaml",
        "service.yaml",
        "netpol.yaml",
      ],
    }),
  ],
  "netpol.yaml": [
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: { name: "allow-to-work-t3code-desktop", namespace: "work" },
      spec: {
        ingress: [
          {
            from: [
              {
                namespaceSelector: {
                  matchLabels: { "kubernetes.io/metadata.name": "tailscale" },
                },
              },
            ],
            ports: [{ port: 3773, protocol: "TCP" }],
          },
        ],
        podSelector: { matchLabels: { app: "work-t3code-desktop" } },
        policyTypes: ["Ingress"],
      },
    },
  ],
  "pvc.yaml": [
    {
      apiVersion: "v1",
      kind: "PersistentVolumeClaim",
      metadata: { name: "data-work-t3code-desktop", namespace: "work" },
      spec: {
        accessModes: ["ReadWriteOnce"],
        resources: { requests: { storage: "250Gi" } },
        storageClassName: "local-path",
      },
    },
    {
      apiVersion: "v1",
      kind: "PersistentVolumeClaim",
      metadata: { name: "t3state-work-t3code-desktop", namespace: "work" },
      spec: {
        accessModes: ["ReadWriteOnce"],
        resources: { requests: { storage: "100Gi" } },
        storageClassName: "local-path",
      },
    },
  ],
  "service.yaml": [
    {
      apiVersion: "v1",
      kind: "Service",
      metadata: { name: "work-t3code-desktop-headless", namespace: "work" },
      spec: {
        clusterIP: "None",
        ports: [{ name: "http", port: 3773, targetPort: "http" }],
        selector: { app: "work-t3code-desktop" },
      },
    },
    {
      apiVersion: "v1",
      kind: "Service",
      metadata: { name: "work-t3code-desktop-0", namespace: "work" },
      spec: {
        ports: [{ name: "http", port: 3773, targetPort: "http" }],
        selector: {
          app: "work-t3code-desktop",
          "statefulset.kubernetes.io/pod-name": "work-t3code-desktop-0",
        },
      },
    },
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "Ingress",
      metadata: {
        annotations: {
          "tailscale.com/proxy-group": "homelab-ingress",
          "tailscale.com/tags": "tag:k8s-operator",
        },
        name: "work-t3code-desktop-0",
        namespace: "work",
      },
      spec: {
        defaultBackend: {
          service: { name: "work-t3code-desktop-0", port: { number: 3773 } },
        },
        ingressClassName: "tailscale",
        tls: [{ hosts: ["work-t3code-desktop-0"] }],
      },
    },
  ],
  "statefulset.yaml": [
    {
      apiVersion: "apps/v1",
      kind: "StatefulSet",
      metadata: { name: "work-t3code-desktop", namespace: "work" },
      spec: {
        replicas: 1,
        selector: { matchLabels: { app: "work-t3code-desktop" } },
        serviceName: "work-t3code-desktop-headless",
        template: {
          metadata: { labels: { app: "work-t3code-desktop" } },
          spec: {
            automountServiceAccountToken: false,
            containers: [
              {
                env: [
                  agentBoard("work-t3code-desktop"),
                  {
                    name: "DOCKER_VM_HOST",
                    valueFrom: {
                      configMapKeyRef: {
                        key: "host",
                        name: "work-docker-desktop-endpoint",
                      },
                    },
                  },
                  {
                    name: "DOCKER_HOST",
                    value: "tcp://$(DOCKER_VM_HOST):2376",
                  },
                  { name: "DOCKER_TLS_VERIFY", value: "1" },
                  {
                    name: "DOCKER_CERT_PATH",
                    value: "/home/node/.t3/tools/work-desktop-vm/tls",
                  },
                  { name: "WORK_RESOURCE_GUARD", value: "1" },
                  { name: "WORK_RESOURCE_SCOPE", value: "work" },
                  { name: "WORK_SERVER_START_GIB", value: "22" },
                  { name: "WORK_GUARD_START_GIB", value: "25" },
                  { name: "WORK_GUARD_STOP_GIB", value: "20" },
                  { name: "WORK_GUARD_POLL_SECONDS", value: "2" },
                  { name: "WORK_GUARD_GRACE_SECONDS", value: "15" },
                  { name: "GITHUB_TOKEN_FILE", value: "/secrets/token" },
                  {
                    name: "WORKSPACE_REPOS",
                    valueFrom: {
                      secretKeyRef: { key: "repos", name: "work-github-token" },
                    },
                  },
                  {
                    name: "CLAUDE_CODE_OAUTH_TOKEN",
                    valueFrom: {
                      secretKeyRef: { key: "token", name: "work-claude-oauth" },
                    },
                  },
                  {
                    name: "DEPOT_TOKEN",
                    valueFrom: {
                      secretKeyRef: {
                        key: "token",
                        name: "work-depot-token",
                        optional: true,
                      },
                    },
                  },
                  {
                    name: "PLAYWRIGHT_BROWSERS_PATH",
                    value: "/home/node/.t3/tools/playwright",
                  },
                  { name: "XDG_CACHE_HOME", value: "/home/node/.t3/cache" },
                  {
                    name: "npm_config_cache",
                    value: "/home/node/.t3/cache/npm",
                  },
                  { name: "UV_CACHE_DIR", value: "/home/node/.t3/cache/uv" },
                  { name: "CARGO_HOME", value: "/home/node/.t3/cache/cargo" },
                  {
                    name: "CURSOR_API_KEY",
                    valueFrom: {
                      secretKeyRef: {
                        key: "token",
                        name: "work-cursor-api-key",
                        optional: true,
                      },
                    },
                  },
                ],
                image: "ghcr.io/gwkline/homelab/t3code:latest",
                name: "work-t3code",
                ports: [{ containerPort: 3773, name: "http" }],
                resources: {
                  limits: { "ephemeral-storage": "16Gi", memory: "38Gi" },
                  requests: {
                    cpu: "1",
                    "ephemeral-storage": "1Gi",
                    memory: "4Gi",
                  },
                },
                securityContext: {
                  allowPrivilegeEscalation: false,
                  capabilities: { drop: ["ALL"] },
                  readOnlyRootFilesystem: true,
                  runAsNonRoot: true,
                  runAsUser: 1000,
                },
                startupProbe: {
                  failureThreshold: 60,
                  httpGet: { path: "/", port: "http" },
                  periodSeconds: 10,
                },
                volumeMounts: [
                  {
                    mountPath: "/docker-client",
                    name: "docker-client",
                    readOnly: true,
                  },
                  { mountPath: "/data", name: "data" },
                  { mountPath: "/home/node", name: "home" },
                  { mountPath: "/home/node/.t3", name: "t3state" },
                  {
                    mountPath: "/usr/local/bin/work-vm",
                    name: "work-vm-cli",
                    readOnly: true,
                    subPath: "work-vm",
                  },
                  {
                    mountPath: "/secrets",
                    name: "work-github-token",
                    readOnly: true,
                  },
                  { mountPath: "/tmp", name: "tmp" },
                ],
              },
            ],
            nodeSelector: { "kubernetes.io/hostname": "gkline-desktop" },
            securityContext: {
              fsGroup: 1000,
              fsGroupChangePolicy: "OnRootMismatch",
              seccompProfile: { type: "RuntimeDefault" },
            },
            terminationGracePeriodSeconds: 60,
            volumes: [
              {
                configMap: { defaultMode: 0o555, name: "work-desktop-vm-cli" },
                name: "work-vm-cli",
              },
              {
                name: "docker-client",
                secret: {
                  defaultMode: 0o440,
                  secretName: "work-docker-client",
                },
              },
              {
                name: "work-github-token",
                secret: { optional: true, secretName: "work-github-token" },
              },
              {
                name: "data",
                persistentVolumeClaim: {
                  claimName: "data-work-t3code-desktop",
                },
              },
              {
                name: "t3state",
                persistentVolumeClaim: {
                  claimName: "t3state-work-t3code-desktop",
                },
              },
              { emptyDir: {}, name: "home" },
              { emptyDir: {}, name: "tmp" },
            ],
          },
        },
      },
    },
  ],
} satisfies ManifestBundle;
