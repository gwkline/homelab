import { kustomization } from "../../scripts/ci/manifest-schema.ts";
import type { ManifestBundle } from "../../scripts/ci/manifest-schema.ts";

// renovate: datasource=docker depName=ghcr.io/ggml-org/llama.cpp
export const LLAMA_CPP_IMAGE =
  "ghcr.io/ggml-org/llama.cpp:server-cuda-b13681@sha256:c6ad467a2ce52c369a72e9f81140c0ebfd725b176f1351dfdb247d8d96d79f47";

export const manifests = {
  "deployment.yaml": [
    {
      apiVersion: "apps/v1",
      kind: "Deployment",
      metadata: { name: "chat-model", namespace: "agents" },
      spec: {
        replicas: 1,
        selector: { matchLabels: { app: "chat-model" } },
        strategy: { type: "Recreate" },
        template: {
          metadata: { labels: { app: "chat-model" } },
          spec: {
            automountServiceAccountToken: false,
            containers: [
              {
                args: [
                  "--model",
                  "/models/Qwen3-8B-Q4_K_M.gguf",
                  "--alias",
                  "qwen3:8b",
                  "--ctx-size",
                  "12288",
                  "--parallel",
                  "1",
                  "--cache-type-k",
                  "q8_0",
                  "--cache-type-v",
                  "q8_0",
                  "--reasoning",
                  "off",
                  "--jinja",
                  "--no-ui",
                ],
                image: LLAMA_CPP_IMAGE,
                livenessProbe: {
                  failureThreshold: 6,
                  httpGet: { path: "/health", port: "http" },
                },
                name: "llama-server",
                ports: [{ containerPort: 8080, name: "http" }],
                readinessProbe: { httpGet: { path: "/health", port: "http" } },
                resources: {
                  limits: { memory: "12Gi" },
                  requests: { cpu: "500m", memory: "2Gi" },
                },
                securityContext: {
                  allowPrivilegeEscalation: false,
                  capabilities: { drop: ["ALL"] },
                  readOnlyRootFilesystem: true,
                },
                startupProbe: {
                  failureThreshold: 60,
                  httpGet: { path: "/health", port: "http" },
                  periodSeconds: 5,
                },
                volumeMounts: [
                  { mountPath: "/models", name: "models", readOnly: true },
                  { mountPath: "/tmp", name: "tmp" },
                ],
              },
            ],
            enableServiceLinks: false,
            initContainers: [
              {
                command: [
                  "/bin/bash",
                  "-euc",
                  [
                    "file=/models/Qwen3-8B-Q4_K_M.gguf",
                    "sha=d98cdcbd03e17ce47681435b5150e34c1417f50b5c0019dd560e4882c5745785",
                    'if [ -f "$file" ] && echo "$sha  $file" | sha256sum -c -; then exit 0; fi',
                    'curl -fL --retry 5 --retry-all-errors -C - -o "$file.part" \\',
                    "  https://huggingface.co/Qwen/Qwen3-8B-GGUF/resolve/7c41481f57cb95916b40956ab2f0b139b296d974/Qwen3-8B-Q4_K_M.gguf",
                    'if ! echo "$sha  $file.part" | sha256sum -c -; then',
                    '  rm "$file.part"',
                    "  exit 1",
                    "fi",
                    'mv "$file.part" "$file"',
                    "",
                  ].join("\n"),
                ],
                image: LLAMA_CPP_IMAGE,
                name: "fetch-model",
                resources: {
                  limits: { memory: "1Gi" },
                  requests: { cpu: "100m", memory: "128Mi" },
                },
                securityContext: {
                  allowPrivilegeEscalation: false,
                  capabilities: { drop: ["ALL"] },
                  readOnlyRootFilesystem: true,
                },
                volumeMounts: [{ mountPath: "/models", name: "models" }],
              },
            ],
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
            volumes: [
              {
                name: "models",
                persistentVolumeClaim: { claimName: "chat-model-weights" },
              },
              { emptyDir: {}, name: "tmp" },
            ],
          },
        },
      },
    },
  ],
  "kustomization.yaml": [
    kustomization({
      labels: [
        {
          includeSelectors: false,
          pairs: { "app.kubernetes.io/name": "chat-model" },
        },
      ],
      resources: [
        "runtimeclass.yaml",
        "pvc.yaml",
        "deployment.yaml",
        "service.yaml",
        "netpol.yaml",
      ],
    }),
  ],
  "netpol.yaml": [
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: { name: "allow-console-to-chat-model", namespace: "agents" },
      spec: {
        ingress: [
          {
            from: [{ podSelector: { matchLabels: { app: "console" } } }],
            ports: [{ port: 8080, protocol: "TCP" }],
          },
        ],
        podSelector: { matchLabels: { app: "chat-model" } },
        policyTypes: ["Ingress"],
      },
    },
  ],
  "pvc.yaml": [
    {
      apiVersion: "v1",
      kind: "PersistentVolumeClaim",
      metadata: { name: "chat-model-weights", namespace: "agents" },
      spec: {
        accessModes: ["ReadWriteOnce"],
        resources: { requests: { storage: "10Gi" } },
        storageClassName: "local-path",
      },
    },
  ],
  "runtimeclass.yaml": [
    {
      apiVersion: "node.k8s.io/v1",
      handler: "nvidia",
      kind: "RuntimeClass",
      metadata: { name: "nvidia" },
    },
  ],
  "service.yaml": [
    {
      apiVersion: "v1",
      kind: "Service",
      metadata: { name: "chat-model", namespace: "agents" },
      spec: {
        ports: [{ name: "http", port: 8080, targetPort: "http" }],
        selector: { app: "chat-model" },
      },
    },
  ],
} satisfies ManifestBundle;
