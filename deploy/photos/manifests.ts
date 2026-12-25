import { dnsEgress, kustomization } from "../../scripts/ci/manifest-schema.ts";
import type { ManifestBundle } from "../../scripts/ci/manifest-schema.ts";

// renovate: datasource=docker depName=docker.io/valkey/valkey
export const valkeyImage =
  "docker.io/valkey/valkey:9@sha256:3add1a336a920ea54770a001ab6feb3da5fceea96a40373a3a2cd469b815f0b7";

// renovate: datasource=docker depName=ghcr.io/immich-app/immich-server
export const immichServerImage =
  "ghcr.io/immich-app/immich-server:v4.0.0@sha256:88829492f94adbfd74200408039fb0be870ebeff1c374976a55a8bfdc7f90ed0";

// renovate: datasource=docker depName=ghcr.io/immich-app/postgres
export const immichPostgresImage =
  "ghcr.io/immich-app/postgres:19-vectorchord1.5.0@sha256:a1c18549fff597b92a7b7dbe25aac3f0a284195b2ca49d89a5fb15a1a226e0c3";

export const manifests = {
  "kustomization.yaml": [
    kustomization({
      configMapGenerator: [
        {
          files: ["config.json", "check-media.mjs"],
          name: "photos-settings",
          namespace: "photos",
        },
      ],
      resources: [
        "namespace.yaml",
        "services.yaml",
        "networkpolicy.yaml",
        "workloads.yaml",
      ],
    }),
  ],
  "namespace.yaml": [
    {
      apiVersion: "v1",
      kind: "Namespace",
      metadata: {
        labels: {
          "pod-security.kubernetes.io/audit": "restricted",
          "pod-security.kubernetes.io/enforce": "restricted",
          "pod-security.kubernetes.io/enforce-version": "latest",
          "pod-security.kubernetes.io/warn": "restricted",
          "policy.sigstore.dev/include": "true",
        },
        name: "photos",
      },
    },
    {
      apiVersion: "v1",
      automountServiceAccountToken: false,
      kind: "ServiceAccount",
      metadata: {
        name: "default",
        namespace: "photos",
      },
    },
  ],
  "networkpolicy.yaml": [
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: {
        name: "default-deny",
        namespace: "photos",
      },
      spec: {
        podSelector: {},
        policyTypes: ["Ingress", "Egress"],
      },
    },
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: {
        name: "server-dependencies",
        namespace: "photos",
      },
      spec: {
        egress: [
          {
            ports: [
              {
                port: 5432,
                protocol: "TCP",
              },
            ],
            to: [
              {
                podSelector: {
                  matchLabels: {
                    app: "immich-db",
                  },
                },
              },
            ],
          },
          {
            ports: [
              {
                port: 6379,
                protocol: "TCP",
              },
            ],
            to: [
              {
                podSelector: {
                  matchLabels: {
                    app: "immich-cache",
                  },
                },
              },
            ],
          },
          dnsEgress,
        ],
        podSelector: {
          matchLabels: {
            app: "immich-server",
          },
        },
        policyTypes: ["Egress"],
      },
    },
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: {
        name: "server-to-db",
        namespace: "photos",
      },
      spec: {
        ingress: [
          {
            from: [
              {
                podSelector: {
                  matchLabels: {
                    app: "immich-server",
                  },
                },
              },
            ],
            ports: [
              {
                port: 5432,
                protocol: "TCP",
              },
            ],
          },
        ],
        podSelector: {
          matchLabels: {
            app: "immich-db",
          },
        },
        policyTypes: ["Ingress"],
      },
    },
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: {
        name: "server-to-cache",
        namespace: "photos",
      },
      spec: {
        ingress: [
          {
            from: [
              {
                podSelector: {
                  matchLabels: {
                    app: "immich-server",
                  },
                },
              },
            ],
            ports: [
              {
                port: 6379,
                protocol: "TCP",
              },
            ],
          },
        ],
        podSelector: {
          matchLabels: {
            app: "immich-cache",
          },
        },
        policyTypes: ["Ingress"],
      },
    },
  ],
  "services.yaml": [
    {
      apiVersion: "v1",
      kind: "Service",
      metadata: {
        name: "immich-server",
        namespace: "photos",
      },
      spec: {
        ports: [
          {
            name: "server",
            port: 2283,
            protocol: "TCP",
            targetPort: 2283,
          },
        ],
        selector: {
          app: "immich-server",
        },
        type: "ClusterIP",
      },
    },
    {
      apiVersion: "v1",
      kind: "Service",
      metadata: {
        name: "immich-db",
        namespace: "photos",
      },
      spec: {
        ports: [
          {
            name: "db",
            port: 5432,
            protocol: "TCP",
            targetPort: 5432,
          },
        ],
        selector: {
          app: "immich-db",
        },
        type: "ClusterIP",
      },
    },
    {
      apiVersion: "v1",
      kind: "Service",
      metadata: {
        name: "immich-cache",
        namespace: "photos",
      },
      spec: {
        ports: [
          {
            name: "cache",
            port: 6379,
            protocol: "TCP",
            targetPort: 6379,
          },
        ],
        selector: {
          app: "immich-cache",
        },
        type: "ClusterIP",
      },
    },
  ],
  "workloads.yaml": [
    {
      apiVersion: "apps/v1",
      kind: "Deployment",
      metadata: {
        labels: {
          "app.kubernetes.io/name": "immich-server",
        },
        name: "immich-server",
        namespace: "photos",
      },
      spec: {
        replicas: 0,
        selector: {
          matchLabels: {
            app: "immich-server",
          },
        },
        strategy: {
          type: "Recreate",
        },
        template: {
          metadata: {
            labels: {
              app: "immich-server",
            },
          },
          spec: {
            automountServiceAccountToken: false,
            containers: [
              {
                env: [
                  {
                    name: "DB_HOSTNAME",
                    value: "immich-db",
                  },
                  {
                    name: "DB_DATABASE_NAME",
                    value: "immich",
                  },
                  {
                    name: "DB_USERNAME",
                    value: "immich_app",
                  },
                  {
                    name: "DB_VECTOR_EXTENSION",
                    value: "vectorchord",
                  },
                  {
                    name: "DB_PASSWORD",
                    valueFrom: {
                      secretKeyRef: {
                        key: "database-password",
                        name: "photos-server",
                      },
                    },
                  },
                  {
                    name: "REDIS_HOSTNAME",
                    value: "immich-cache",
                  },
                  {
                    name: "REDIS_PASSWORD",
                    valueFrom: {
                      secretKeyRef: {
                        key: "cache-password",
                        name: "photos-server",
                      },
                    },
                  },
                  {
                    name: "IMMICH_CONFIG_FILE",
                    value: "/etc/immich/config.json",
                  },
                ],
                image: immichServerImage,
                name: "immich-server",
                ports: [
                  {
                    containerPort: 2283,
                    name: "server",
                  },
                ],
                readinessProbe: {
                  periodSeconds: 10,
                  tcpSocket: {
                    port: 2283,
                  },
                },
                resources: {
                  limits: {
                    cpu: "3",
                    "ephemeral-storage": "3Gi",
                    memory: "4Gi",
                  },
                  requests: {
                    cpu: "100m",
                    "ephemeral-storage": "128Mi",
                    memory: "1Gi",
                  },
                },
                securityContext: {
                  allowPrivilegeEscalation: false,
                  capabilities: {
                    drop: ["ALL"],
                  },
                },
                volumeMounts: [
                  {
                    mountPath: "/data",
                    name: "media",
                    subPath: "library",
                  },
                  {
                    mountPath: "/cache",
                    name: "scratch",
                  },
                  {
                    mountPath: "/etc/immich",
                    name: "settings",
                    readOnly: true,
                  },
                ],
              },
            ],
            enableServiceLinks: false,
            initContainers: [
              {
                command: ["node", "/etc/immich/check-media.mjs", "/volume"],
                env: [
                  {
                    name: "PHOTOS_VOLUME_ID",
                    valueFrom: {
                      configMapKeyRef: {
                        key: "id",
                        name: "photos-volume",
                      },
                    },
                  },
                ],
                image: immichServerImage,
                name: "check-media",
                resources: {
                  limits: {
                    cpu: "250m",
                    memory: "128Mi",
                  },
                  requests: {
                    cpu: "10m",
                    memory: "32Mi",
                  },
                },
                securityContext: {
                  allowPrivilegeEscalation: false,
                  capabilities: {
                    drop: ["ALL"],
                  },
                  readOnlyRootFilesystem: true,
                },
                volumeMounts: [
                  {
                    mountPath: "/volume",
                    name: "media",
                    readOnly: true,
                  },
                  {
                    mountPath: "/etc/immich",
                    name: "settings",
                    readOnly: true,
                  },
                ],
              },
            ],
            securityContext: {
              runAsGroup: 1000,
              runAsNonRoot: true,
              runAsUser: 1000,
              seccompProfile: {
                type: "RuntimeDefault",
              },
            },
            terminationGracePeriodSeconds: 60,
            volumes: [
              {
                name: "media",
                persistentVolumeClaim: {
                  claimName: "photos-media",
                },
              },
              {
                emptyDir: {
                  sizeLimit: "2Gi",
                },
                name: "scratch",
              },
              {
                configMap: {
                  name: "photos-settings",
                },
                name: "settings",
              },
            ],
          },
        },
      },
    },
    {
      apiVersion: "apps/v1",
      kind: "Deployment",
      metadata: {
        labels: {
          "app.kubernetes.io/name": "immich-db",
        },
        name: "immich-db",
        namespace: "photos",
      },
      spec: {
        replicas: 0,
        selector: {
          matchLabels: {
            app: "immich-db",
          },
        },
        strategy: {
          type: "Recreate",
        },
        template: {
          metadata: {
            labels: {
              app: "immich-db",
            },
          },
          spec: {
            automountServiceAccountToken: false,
            containers: [
              {
                env: [
                  {
                    name: "POSTGRES_USER",
                    value: "postgres",
                  },
                  {
                    name: "POSTGRES_DB",
                    value: "immich",
                  },
                  {
                    name: "POSTGRES_INITDB_ARGS",
                    value: "--data-checksums",
                  },
                  {
                    name: "PGDATA",
                    value: "/var/lib/postgresql/19/docker",
                  },
                  {
                    name: "POSTGRES_PASSWORD",
                    valueFrom: {
                      secretKeyRef: {
                        key: "password",
                        name: "photos-db-bootstrap",
                      },
                    },
                  },
                ],
                image: immichPostgresImage,
                name: "immich-db",
                ports: [
                  {
                    containerPort: 5432,
                    name: "db",
                  },
                ],
                readinessProbe: {
                  periodSeconds: 10,
                  tcpSocket: {
                    port: 5432,
                  },
                },
                resources: {
                  limits: {
                    cpu: "2",
                    "ephemeral-storage": "1Gi",
                    memory: "4Gi",
                  },
                  requests: {
                    cpu: "100m",
                    "ephemeral-storage": "128Mi",
                    memory: "2Gi",
                  },
                },
                securityContext: {
                  allowPrivilegeEscalation: false,
                  capabilities: {
                    drop: ["ALL"],
                  },
                },
                volumeMounts: [
                  {
                    mountPath: "/var/lib/postgresql",
                    name: "database",
                  },
                  {
                    mountPath: "/dev/shm",
                    name: "shared-memory",
                  },
                ],
              },
            ],
            enableServiceLinks: false,
            securityContext: {
              fsGroup: 1000,
              fsGroupChangePolicy: "OnRootMismatch",
              runAsGroup: 1000,
              runAsNonRoot: true,
              runAsUser: 1000,
              seccompProfile: {
                type: "RuntimeDefault",
              },
            },
            terminationGracePeriodSeconds: 60,
            volumes: [
              {
                name: "database",
                persistentVolumeClaim: {
                  claimName: "photos-db",
                },
              },
              {
                emptyDir: {
                  medium: "Memory",
                  sizeLimit: "128Mi",
                },
                name: "shared-memory",
              },
            ],
          },
        },
      },
    },
    {
      apiVersion: "apps/v1",
      kind: "Deployment",
      metadata: {
        labels: {
          "app.kubernetes.io/name": "immich-cache",
        },
        name: "immich-cache",
        namespace: "photos",
      },
      spec: {
        replicas: 0,
        selector: {
          matchLabels: {
            app: "immich-cache",
          },
        },
        strategy: {
          type: "Recreate",
        },
        template: {
          metadata: {
            labels: {
              app: "immich-cache",
            },
          },
          spec: {
            automountServiceAccountToken: false,
            containers: [
              {
                args: [
                  "valkey-server",
                  "--aclfile",
                  "/etc/valkey/users.acl",
                  "--appendonly",
                  "yes",
                  "--maxmemory-policy",
                  "noeviction",
                ],
                image: valkeyImage,
                name: "immich-cache",
                ports: [
                  {
                    containerPort: 6379,
                    name: "cache",
                  },
                ],
                readinessProbe: {
                  periodSeconds: 10,
                  tcpSocket: {
                    port: 6379,
                  },
                },
                resources: {
                  limits: {
                    cpu: "1",
                    "ephemeral-storage": "512Mi",
                    memory: "512Mi",
                  },
                  requests: {
                    cpu: "100m",
                    "ephemeral-storage": "128Mi",
                    memory: "128Mi",
                  },
                },
                securityContext: {
                  allowPrivilegeEscalation: false,
                  capabilities: {
                    drop: ["ALL"],
                  },
                },
                volumeMounts: [
                  {
                    mountPath: "/data",
                    name: "queue",
                  },
                  {
                    mountPath: "/etc/valkey",
                    name: "acl",
                    readOnly: true,
                  },
                ],
              },
            ],
            enableServiceLinks: false,
            securityContext: {
              fsGroup: 1000,
              fsGroupChangePolicy: "OnRootMismatch",
              runAsGroup: 1000,
              runAsNonRoot: true,
              runAsUser: 1000,
              seccompProfile: {
                type: "RuntimeDefault",
              },
            },
            terminationGracePeriodSeconds: 60,
            volumes: [
              {
                name: "queue",
                persistentVolumeClaim: {
                  claimName: "photos-queue",
                },
              },
              {
                name: "acl",
                secret: {
                  defaultMode: 288,
                  secretName: "photos-cache",
                },
              },
            ],
          },
        },
      },
    },
  ],
} satisfies ManifestBundle;
