import {
  externalSecret,
  kustomization,
} from "../../scripts/ci/manifest-schema.ts";
import type { ManifestBundle } from "../../scripts/ci/manifest-schema.ts";

const t3codeImage = "ghcr.io/gwkline/homelab/t3code:latest";

export const manifests = {
  "claude-oauth.yaml": [
    externalSecret("work-claude-oauth", "work", "work-claude-oauth", ["token"]),
  ],
  "depot-token.yaml": [
    externalSecret("work-depot-token", "work", "work-depot-token", ["token"]),
  ],
  "kustomization.yaml": [
    kustomization({
      labels: [
        {
          includeSelectors: false,
          pairs: {
            "app.kubernetes.io/name": "work-t3code",
          },
        },
      ],
      resources: [
        "t3state-pvc.yaml",
        "ssd-storage.yaml",
        "claude-oauth.yaml",
        "depot-token.yaml",
        "netpol.yaml",
        "service.yaml",
        "statefulset.yaml",
      ],
    }),
  ],
  "netpol.yaml": [
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: {
        name: "allow-to-work-t3code",
        namespace: "work",
      },
      spec: {
        ingress: [
          {
            from: [
              {
                namespaceSelector: {
                  matchLabels: {
                    "kubernetes.io/metadata.name": "tailscale",
                  },
                },
              },
            ],
            ports: [
              {
                port: 3773,
                protocol: "TCP",
              },
            ],
          },
        ],
        podSelector: {
          matchLabels: {
            app: "work-t3code",
          },
        },
        policyTypes: ["Ingress"],
      },
    },
  ],
  "service.yaml": [
    {
      apiVersion: "v1",
      kind: "Service",
      metadata: {
        name: "work-t3code-headless",
        namespace: "work",
      },
      spec: {
        clusterIP: "None",
        ports: [
          {
            name: "http",
            port: 3773,
            targetPort: "http",
          },
        ],
        selector: {
          app: "work-t3code",
        },
      },
    },
    {
      apiVersion: "v1",
      kind: "Service",
      metadata: {
        name: "work-t3code-0",
        namespace: "work",
      },
      spec: {
        ports: [
          {
            name: "http",
            port: 3773,
            targetPort: "http",
          },
        ],
        selector: {
          app: "work-t3code",
          "statefulset.kubernetes.io/pod-name": "work-t3code-0",
        },
        type: "ClusterIP",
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
        name: "work-t3code-0",
        namespace: "work",
      },
      spec: {
        defaultBackend: {
          service: {
            name: "work-t3code-0",
            port: {
              number: 3773,
            },
          },
        },
        ingressClassName: "tailscale",
        tls: [
          {
            hosts: ["work-t3code-0"],
          },
        ],
      },
    },
  ],
  "ssd-storage.yaml": [
    {
      apiVersion: "v1",
      kind: "PersistentVolume",
      metadata: {
        name: "work-t3code-data-ssd",
      },
      spec: {
        accessModes: ["ReadWriteOnce"],
        capacity: {
          storage: "60Gi",
        },
        claimRef: {
          name: "data-work-t3code-ssd",
          namespace: "work",
        },
        local: {
          path: "/srv/work-docker/work-t3code/data",
        },
        nodeAffinity: {
          required: {
            nodeSelectorTerms: [
              {
                matchExpressions: [
                  {
                    key: "kubernetes.io/hostname",
                    operator: "In",
                    values: ["agent-1"],
                  },
                ],
              },
            ],
          },
        },
        persistentVolumeReclaimPolicy: "Retain",
        storageClassName: "",
        volumeMode: "Filesystem",
      },
    },
    {
      apiVersion: "v1",
      kind: "PersistentVolume",
      metadata: {
        name: "work-t3code-state-ssd",
      },
      spec: {
        accessModes: ["ReadWriteOnce"],
        capacity: {
          storage: "40Gi",
        },
        claimRef: {
          name: "t3state-work-t3code-ssd",
          namespace: "work",
        },
        local: {
          path: "/srv/work-docker/work-t3code/t3state",
        },
        nodeAffinity: {
          required: {
            nodeSelectorTerms: [
              {
                matchExpressions: [
                  {
                    key: "kubernetes.io/hostname",
                    operator: "In",
                    values: ["agent-1"],
                  },
                ],
              },
            ],
          },
        },
        persistentVolumeReclaimPolicy: "Retain",
        storageClassName: "",
        volumeMode: "Filesystem",
      },
    },
    {
      apiVersion: "v1",
      kind: "PersistentVolumeClaim",
      metadata: {
        name: "data-work-t3code-ssd",
        namespace: "work",
      },
      spec: {
        accessModes: ["ReadWriteOnce"],
        resources: {
          requests: {
            storage: "60Gi",
          },
        },
        storageClassName: "",
        volumeName: "work-t3code-data-ssd",
      },
    },
    {
      apiVersion: "v1",
      kind: "PersistentVolumeClaim",
      metadata: {
        name: "t3state-work-t3code-ssd",
        namespace: "work",
      },
      spec: {
        accessModes: ["ReadWriteOnce"],
        resources: {
          requests: {
            storage: "40Gi",
          },
        },
        storageClassName: "",
        volumeName: "work-t3code-state-ssd",
      },
    },
  ],
  "statefulset.yaml": [
    {
      apiVersion: "apps/v1",
      kind: "StatefulSet",
      metadata: {
        name: "work-t3code",
        namespace: "work",
      },
      spec: {
        replicas: 1,
        selector: {
          matchLabels: {
            app: "work-t3code",
          },
        },
        serviceName: "work-t3code-headless",
        template: {
          metadata: {
            labels: {
              app: "work-t3code",
            },
          },
          spec: {
            automountServiceAccountToken: false,
            containers: [
              {
                env: [
                  {
                    name: "DOCKER_VM_HOST",
                    valueFrom: {
                      configMapKeyRef: {
                        key: "host",
                        name: "work-docker-endpoint",
                      },
                    },
                  },
                  {
                    name: "DOCKER_HOST",
                    value: "tcp://$(DOCKER_VM_HOST):2376",
                  },
                  {
                    name: "DOCKER_TLS_VERIFY",
                    value: "1",
                  },
                  {
                    name: "DOCKER_CERT_PATH",
                    value: "/docker-client",
                  },
                  {
                    name: "WORK_RESOURCE_GUARD",
                    value: "1",
                  },
                  {
                    name: "WORK_RESOURCE_SCOPE",
                    value: "work",
                  },
                  {
                    name: "WORK_SCRATCH_DIR",
                    value: "/home/node/.t3/scratch",
                  },
                  {
                    name: "TMPDIR",
                    value: "/home/node/.t3/scratch",
                  },
                  {
                    name: "AGENT_STATE_LOCK",
                    value: "/data/.agent-state.lock",
                  },
                  {
                    name: "WORK_SERVER_START_GIB",
                    value: "22",
                  },
                  {
                    name: "WORK_GUARD_START_GIB",
                    value: "25",
                  },
                  {
                    name: "WORK_GUARD_STOP_GIB",
                    value: "20",
                  },
                  {
                    name: "WORK_GUARD_POLL_SECONDS",
                    value: "2",
                  },
                  {
                    name: "WORK_GUARD_GRACE_SECONDS",
                    value: "15",
                  },
                  {
                    name: "GITHUB_TOKEN_FILE",
                    value: "/secrets/token",
                  },
                  {
                    name: "WORKSPACE_REPOS",
                    valueFrom: {
                      secretKeyRef: {
                        key: "repos",
                        name: "work-github-token",
                      },
                    },
                  },
                  {
                    name: "CLAUDE_CODE_OAUTH_TOKEN",
                    valueFrom: {
                      secretKeyRef: {
                        key: "token",
                        name: "work-claude-oauth",
                      },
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
                  {
                    name: "XDG_CACHE_HOME",
                    value: "/home/node/.t3/cache",
                  },
                  {
                    name: "npm_config_cache",
                    value: "/home/node/.t3/cache/npm",
                  },
                  {
                    name: "UV_CACHE_DIR",
                    value: "/home/node/.t3/cache/uv",
                  },
                  {
                    name: "CARGO_HOME",
                    value: "/home/node/.t3/cache/cargo",
                  },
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
                image: t3codeImage,
                name: "work-t3code",
                ports: [
                  {
                    containerPort: 3773,
                    name: "http",
                  },
                ],
                resources: {
                  limits: {
                    "ephemeral-storage": "26Gi",
                    memory: "32Gi",
                  },
                  requests: {
                    cpu: "1",
                    "ephemeral-storage": "1Gi",
                    memory: "4Gi",
                  },
                },
                securityContext: {
                  allowPrivilegeEscalation: false,
                  capabilities: {
                    drop: ["ALL"],
                  },
                  readOnlyRootFilesystem: true,
                  runAsNonRoot: true,
                  runAsUser: 1000,
                },
                startupProbe: {
                  failureThreshold: 60,
                  httpGet: {
                    path: "/",
                    port: "http",
                  },
                  periodSeconds: 10,
                },
                volumeMounts: [
                  {
                    mountPath: "/docker-client",
                    name: "docker-client",
                    readOnly: true,
                  },
                  {
                    mountPath: "/data",
                    name: "data",
                  },
                  {
                    mountPath: "/home/node",
                    name: "home",
                  },
                  {
                    mountPath: "/home/node/.t3",
                    name: "t3state",
                  },
                  {
                    mountPath: "/secrets",
                    name: "work-github-token",
                    readOnly: true,
                  },
                  {
                    mountPath: "/tmp",
                    name: "t3state",
                    subPath: "scratch",
                  },
                ],
              },
            ],
            securityContext: {
              fsGroup: 1000,
              fsGroupChangePolicy: "OnRootMismatch",
              seccompProfile: {
                type: "RuntimeDefault",
              },
            },
            terminationGracePeriodSeconds: 60,
            volumes: [
              {
                name: "docker-client",
                secret: {
                  defaultMode: 288,
                  secretName: "work-docker-client",
                },
              },
              {
                name: "work-github-token",
                secret: {
                  optional: true,
                  secretName: "work-github-token",
                },
              },
              {
                name: "data",
                persistentVolumeClaim: {
                  claimName: "data-work-t3code-ssd",
                },
              },
              {
                name: "t3state",
                persistentVolumeClaim: {
                  claimName: "t3state-work-t3code-ssd",
                },
              },
              {
                emptyDir: {},
                name: "home",
              },
            ],
          },
        },
      },
    },
  ],
  "t3state-pvc.yaml": [
    {
      apiVersion: "v1",
      kind: "PersistentVolumeClaim",
      metadata: {
        name: "t3state-work-t3code-0",
        namespace: "work",
      },
      spec: {
        accessModes: ["ReadWriteOnce"],
        resources: {
          requests: {
            storage: "5Gi",
          },
        },
      },
    },
  ],
} satisfies ManifestBundle;
