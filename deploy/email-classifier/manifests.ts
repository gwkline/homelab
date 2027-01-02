import {
  dnsEgress,
  kustomization,
  publicInternet,
  tailnetIngress,
} from "../../scripts/ci/manifest-schema.ts";
import type { ManifestBundle } from "../../scripts/ci/manifest-schema.ts";
import { coreIngressAnnotations } from "../tailscale/manifests.ts";

// renovate: datasource=docker depName=python
export const pythonImage =
  "python:3.12-slim@sha256:5e2bdb1b0d542d5039cffb8181c65930093949194a65c365dfb1b0fe13a4fa5b";

export const manifests = {
  "deployment.yaml": [
    {
      apiVersion: "apps/v1",
      kind: "Deployment",
      metadata: {
        labels: {
          app: "email-classifier",
        },
        name: "email-classifier",
        namespace: "email-agent",
      },
      spec: {
        replicas: 1,
        selector: {
          matchLabels: {
            app: "email-classifier",
          },
        },
        template: {
          metadata: {
            labels: {
              app: "email-classifier",
            },
          },
          spec: {
            automountServiceAccountToken: false,
            containers: [
              {
                args: [
                  "while [ ! -f /state/ec-home/artifacts/model/model.joblib ]; do sleep 10; done; exec /state/venv/bin/python -m uvicorn main:app --host 127.0.0.1 --port 8081",
                ],
                command: ["/bin/sh", "-c"],
                env: [
                  {
                    name: "EMAIL_CLASSIFIER_HOME",
                    value: "/state/ec-home",
                  },
                  {
                    name: "PYTHONPATH",
                    value: "/app",
                  },
                  {
                    name: "HF_HUB_OFFLINE",
                    value: "1",
                  },
                  {
                    name: "TRANSFORMERS_OFFLINE",
                    value: "1",
                  },
                  {
                    name: "NEURAL_MODEL_DIR",
                    value: "/neural-state/neural-model-v4",
                  },
                ],
                image: pythonImage,
                name: "api",
                resources: {
                  limits: {
                    memory: "10Gi",
                  },
                  requests: {
                    cpu: "500m",
                    memory: "1Gi",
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
                volumeMounts: [
                  {
                    mountPath: "/state",
                    name: "state",
                  },
                  {
                    mountPath: "/neural-state",
                    name: "neural",
                  },
                  {
                    mountPath: "/app",
                    name: "api-code",
                    readOnly: true,
                  },
                  {
                    mountPath: "/tmp",
                    name: "api-tmp",
                  },
                ],
                workingDir: "/app",
              },
              {
                env: [
                  {
                    name: "WORKER_URL",
                    value: "http://127.0.0.1:8081",
                  },
                  {
                    name: "GPU_CLASSIFIER_ADDRESS",
                    valueFrom: {
                      configMapKeyRef: {
                        key: "address",
                        name: "email-classifier-gpu-route",
                        optional: true,
                      },
                    },
                  },
                  {
                    name: "GPU_CLASSIFIER_HOSTNAME",
                    valueFrom: {
                      configMapKeyRef: {
                        key: "hostname",
                        name: "email-classifier-gpu-route",
                        optional: true,
                      },
                    },
                  },
                ],
                image:
                  "ghcr.io/gwkline/homelab/email-classifier-gateway:latest",
                livenessProbe: {
                  httpGet: {
                    path: "/healthz",
                    port: "http",
                  },
                  periodSeconds: 20,
                },
                name: "gateway",
                ports: [
                  {
                    containerPort: 8080,
                    name: "http",
                  },
                ],
                readinessProbe: {
                  httpGet: {
                    path: "/readyz",
                    port: "http",
                  },
                  periodSeconds: 10,
                  timeoutSeconds: 2,
                },
                resources: {
                  limits: {
                    memory: "256Mi",
                  },
                  requests: {
                    cpu: "50m",
                    memory: "64Mi",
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
                    path: "/healthz",
                    port: "http",
                  },
                  periodSeconds: 10,
                },
                volumeMounts: [
                  {
                    mountPath: "/tmp",
                    name: "gateway-tmp",
                  },
                ],
              },
            ],
            securityContext: {
              fsGroup: 1000,
              seccompProfile: {
                type: "RuntimeDefault",
              },
            },
            volumes: [
              {
                name: "state",
                persistentVolumeClaim: {
                  claimName: "email-classifier-state",
                },
              },
              {
                name: "neural",
                persistentVolumeClaim: {
                  claimName: "email-classifier-neural",
                },
              },
              {
                configMap: {
                  name: "email-classifier-api",
                },
                name: "api-code",
              },
              {
                emptyDir: {
                  sizeLimit: "256Mi",
                },
                name: "api-tmp",
              },
              {
                emptyDir: {
                  medium: "Memory",
                  sizeLimit: "64Mi",
                },
                name: "gateway-tmp",
              },
            ],
          },
        },
      },
    },
  ],
  "ingress.yaml": [
    tailnetIngress("email-classifier", "email-agent", coreIngressAnnotations),
  ],
  "kustomization.yaml": [
    kustomization({
      configMapGenerator: [
        {
          files: ["api/main.py"],
          name: "email-classifier-api",
        },
        {
          files: ["requirements.txt"],
          name: "email-classifier-populate",
          options: {
            disableNameSuffixHash: true,
          },
        },
      ],
      labels: [
        {
          includeSelectors: false,
          pairs: {
            "app.kubernetes.io/name": "email-classifier",
          },
        },
      ],
      namespace: "email-agent",
      resources: [
        "pvc.yaml",
        "neural-pvc.yaml",
        "netpol.yaml",
        "service.yaml",
        "deployment.yaml",
        "ingress.yaml",
      ],
    }),
  ],
  "netpol.yaml": [
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: {
        name: "default-deny-ingress",
        namespace: "email-agent",
      },
      spec: {
        podSelector: {},
        policyTypes: ["Ingress"],
      },
    },
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: {
        name: "allow-same-namespace",
        namespace: "email-agent",
      },
      spec: {
        ingress: [
          {
            from: [
              {
                podSelector: {},
              },
            ],
          },
        ],
        podSelector: {},
        policyTypes: ["Ingress"],
      },
    },
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: {
        name: "allow-tailscale-to-email-classifier",
        namespace: "email-agent",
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
                port: 8080,
                protocol: "TCP",
              },
            ],
          },
        ],
        podSelector: {
          matchLabels: {
            app: "email-classifier",
          },
        },
        policyTypes: ["Ingress"],
      },
    },
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: {
        name: "allow-console-to-email-classifier",
        namespace: "email-agent",
      },
      spec: {
        ingress: [
          {
            from: [
              {
                namespaceSelector: {
                  matchLabels: {
                    "kubernetes.io/metadata.name": "agents",
                  },
                },
                podSelector: {
                  matchLabels: {
                    app: "console",
                  },
                },
              },
            ],
            ports: [
              {
                port: 8080,
                protocol: "TCP",
              },
            ],
          },
        ],
        podSelector: {
          matchLabels: {
            app: "email-classifier",
          },
        },
        policyTypes: ["Ingress"],
      },
    },
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: {
        name: "allow-email-triage-to-email-classifier",
        namespace: "email-agent",
      },
      spec: {
        ingress: [
          {
            from: [
              {
                namespaceSelector: {
                  matchLabels: {
                    "kubernetes.io/metadata.name": "agents",
                  },
                },
                podSelector: {
                  matchLabels: {
                    app: "email-triage",
                  },
                },
              },
            ],
            ports: [
              {
                port: 8080,
                protocol: "TCP",
              },
            ],
          },
        ],
        podSelector: {
          matchLabels: {
            app: "email-classifier",
          },
        },
        policyTypes: ["Ingress"],
      },
    },
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: {
        name: "default-deny-egress",
        namespace: "email-agent",
      },
      spec: {
        podSelector: {},
        policyTypes: ["Egress"],
      },
    },
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: {
        name: "populate-egress-public",
        namespace: "email-agent",
      },
      spec: {
        egress: [
          dnsEgress,
          {
            to: [publicInternet],
          },
        ],
        podSelector: {
          matchLabels: {
            app: "email-classifier-populate",
          },
        },
        policyTypes: ["Egress"],
      },
    },
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: {
        name: "client-egress-in-namespace",
        namespace: "email-agent",
      },
      spec: {
        egress: [
          dnsEgress,
          {
            to: [
              {
                podSelector: {},
              },
            ],
          },
        ],
        podSelector: {
          matchExpressions: [
            {
              key: "app",
              operator: "NotIn",
              values: ["email-classifier"],
            },
          ],
        },
        policyTypes: ["Egress"],
      },
    },
  ],
  "neural-pvc.yaml": [
    {
      apiVersion: "v1",
      kind: "PersistentVolumeClaim",
      metadata: {
        name: "email-classifier-neural",
        namespace: "email-agent",
      },
      spec: {
        accessModes: ["ReadWriteOnce"],
        resources: {
          requests: {
            storage: "8Gi",
          },
        },
      },
    },
  ],
  "pvc.yaml": [
    {
      apiVersion: "v1",
      kind: "PersistentVolumeClaim",
      metadata: {
        name: "email-classifier-state",
        namespace: "email-agent",
      },
      spec: {
        accessModes: ["ReadWriteOnce"],
        resources: {
          requests: {
            storage: "3Gi",
          },
        },
      },
    },
  ],
  "service.yaml": [
    {
      apiVersion: "v1",
      kind: "Service",
      metadata: {
        labels: {
          app: "email-classifier",
        },
        name: "email-classifier",
        namespace: "email-agent",
      },
      spec: {
        ports: [
          {
            name: "http",
            port: 80,
            targetPort: "http",
          },
        ],
        selector: {
          app: "email-classifier",
        },
      },
    },
  ],
} satisfies ManifestBundle;
