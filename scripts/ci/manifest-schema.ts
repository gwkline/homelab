import { Schema } from "effect";

const {
  Array: List,
  Boolean,
  Int,
  Literal,
  optionalKey: optional,
  String,
  Struct,
} = Schema;
const Strings = List(String);
const StringMap = Schema.Record(String, String);
const NamedPort = Schema.Union([Int, String]);
const Metadata = Struct({
  annotations: optional(StringMap),
  labels: optional(StringMap),
  name: String,
  namespace: optional(String),
});
const Selector = Struct({ matchLabels: StringMap });
const selectorRequirements = <const O extends readonly string[]>(
  operators: O
) =>
  List(
    Struct({
      key: String,
      operator: Schema.Literals(operators),
      values: optional(Strings),
    })
  );
const labelRequirements = ["In", "NotIn", "Exists", "DoesNotExist"] as const;
const NetworkSelector = Struct({
  matchExpressions: optional(selectorRequirements(labelRequirements)),
  matchLabels: optional(StringMap),
});
const KeyRef = Struct({
  key: String,
  name: String,
  namespace: optional(String),
});
const PodKeyRef = Struct({
  key: String,
  name: String,
  optional: optional(Boolean),
});

const resource = <
  const A extends string,
  const K extends string,
  const F extends Schema.Struct.Fields,
>(
  apiVersion: A,
  kind: K,
  fields: F
) =>
  Struct({
    apiVersion: Literal(apiVersion),
    kind: Literal(kind),
    metadata: Metadata,
    ...fields,
  });

const Kustomization = Struct({
  apiVersion: Literal("kustomize.config.k8s.io/v1beta1"),
  components: optional(Strings),
  configMapGenerator: optional(
    List(
      Struct({
        files: Strings,
        name: String,
        namespace: optional(String),
        options: optional(Struct({ disableNameSuffixHash: Boolean })),
      })
    )
  ),
  images: optional(
    List(
      Struct({
        digest: optional(String),
        name: String,
        newTag: optional(String),
      })
    )
  ),
  kind: Literal("Kustomization"),
  labels: optional(
    List(Struct({ includeSelectors: optional(Boolean), pairs: StringMap }))
  ),
  namespace: optional(String),
  patches: optional(
    List(
      Struct({ patch: String, target: Struct({ kind: String, name: String }) })
    )
  ),
  resources: Strings,
});

const ClaimSpec = Struct({
  accessModes: Strings,
  resources: Struct({ requests: Struct({ storage: String }) }),
  storageClassName: optional(String),
  volumeName: optional(String),
});
const PersistentVolume = resource("v1", "PersistentVolume", {
  spec: Struct({
    accessModes: Strings,
    capacity: Struct({ storage: String }),
    claimRef: Struct({ name: String, namespace: String }),
    local: Struct({ path: String }),
    nodeAffinity: Struct({
      required: Struct({
        nodeSelectorTerms: List(
          Struct({
            matchExpressions: selectorRequirements([
              ...labelRequirements,
              "Gt",
              "Lt",
            ]),
          })
        ),
      }),
    }),
    persistentVolumeReclaimPolicy: Schema.Literals([
      "Delete",
      "Retain",
      "Recycle",
    ]),
    storageClassName: String,
    volumeMode: Schema.Literals(["Block", "Filesystem"]),
  }),
});
const PersistentVolumeClaim = resource("v1", "PersistentVolumeClaim", {
  spec: ClaimSpec,
});
const Namespace = resource("v1", "Namespace", {});
const ServiceAccount = resource("v1", "ServiceAccount", {
  automountServiceAccountToken: optional(Boolean),
});
const ConfigMap = resource("v1", "ConfigMap", { data: optional(StringMap) });
const ServiceAccountToken = resource("v1", "Secret", {
  type: Literal("kubernetes.io/service-account-token"),
});
const RuntimeClass = resource("node.k8s.io/v1", "RuntimeClass", {
  handler: String,
});
const Protocol = Schema.Literals(["TCP", "UDP", "SCTP"]);
const Service = resource("v1", "Service", {
  spec: Struct({
    clusterIP: optional(String),
    ports: optional(
      List(
        Struct({
          name: String,
          port: Int,
          protocol: optional(Protocol),
          targetPort: optional(NamedPort),
        })
      )
    ),
    publishNotReadyAddresses: optional(Boolean),
    selector: StringMap,
    type: optional(String),
  }),
});

const Ingress = resource("networking.k8s.io/v1", "Ingress", {
  spec: Struct({
    defaultBackend: Struct({
      service: Struct({ name: String, port: Struct({ number: Int }) }),
    }),
    ingressClassName: String,
    tls: List(Struct({ hosts: Strings })),
  }),
});
const NetworkPeer = Schema.Union([
  Struct({
    namespaceSelector: optional(NetworkSelector),
    podSelector: optional(NetworkSelector),
  }),
  Struct({
    ipBlock: Struct({ cidr: String, except: optional(Strings) }),
  }),
]);
const NetworkPorts = List(Struct({ port: NamedPort, protocol: Protocol }));
const NetworkPolicy = resource("networking.k8s.io/v1", "NetworkPolicy", {
  spec: Struct({
    egress: optional(
      List(Struct({ ports: optional(NetworkPorts), to: List(NetworkPeer) }))
    ),
    ingress: optional(
      List(
        Struct({
          from: optional(List(NetworkPeer)),
          ports: optional(NetworkPorts),
        })
      )
    ),
    podSelector: NetworkSelector,
    policyTypes: List(Schema.Literals(["Ingress", "Egress"])),
  }),
});

const ExternalSecret = resource("external-secrets.io/v1", "ExternalSecret", {
  spec: Struct({
    data: List(
      Struct({ remoteRef: Struct({ key: String }), secretKey: String })
    ),
    refreshInterval: String,
    secretStoreRef: Struct({
      kind: Schema.Literals(["SecretStore", "ClusterSecretStore"]),
      name: String,
    }),
    target: Struct({
      creationPolicy: optional(
        Schema.Literals(["Owner", "Orphan", "Merge", "None"])
      ),
      name: String,
      template: optional(
        Struct({ data: StringMap, engineVersion: Literal("v2") })
      ),
    }),
  }),
});
const ClusterSecretStore = resource(
  "external-secrets.io/v1",
  "ClusterSecretStore",
  {
    spec: Struct({
      conditions: List(Struct({ namespaces: Strings })),
      provider: Struct({
        onepasswordSDK: Struct({
          auth: Struct({ serviceAccountSecretRef: KeyRef }),
          cache: Struct({ maxSize: Int, ttl: String }),
          vault: String,
        }),
      }),
    }),
  }
);

const rbacApi = "rbac.authorization.k8s.io/v1";
const ResourceRule = Struct({
  apiGroups: Strings,
  resourceNames: optional(Strings),
  resources: Strings,
  verbs: Strings,
});
const NonResourceRule = Struct({ nonResourceURLs: Strings, verbs: Strings });
const ClusterRole = resource(rbacApi, "ClusterRole", {
  rules: List(Schema.Union([ResourceRule, NonResourceRule])),
});
const Role = resource(rbacApi, "Role", { rules: List(ResourceRule) });
const Subjects = List(
  Struct({ kind: String, name: String, namespace: optional(String) })
);
const roleRef = <const K extends string>(kind: K) =>
  Struct({
    apiGroup: Literal("rbac.authorization.k8s.io"),
    kind: Literal(kind),
    name: String,
  });
const ClusterRoleBinding = resource(rbacApi, "ClusterRoleBinding", {
  roleRef: roleRef("ClusterRole"),
  subjects: Subjects,
});
const RoleBinding = resource(rbacApi, "RoleBinding", {
  roleRef: Schema.Union([roleRef("Role"), roleRef("ClusterRole")]),
  subjects: Subjects,
});

const admissionApi = "admissionregistration.k8s.io/v1";
const NamedExpression = Struct({ expression: String, name: String });
const AdmissionMatchResources = Struct({
  objectSelector: optional(NetworkSelector),
  resourceRules: optional(
    List(
      Struct({
        apiGroups: Strings,
        apiVersions: Strings,
        operations: List(
          Schema.Literals(["CREATE", "UPDATE", "DELETE", "CONNECT", "*"])
        ),
        resources: Strings,
      })
    )
  ),
});
const ValidatingAdmissionPolicy = resource(
  admissionApi,
  "ValidatingAdmissionPolicy",
  {
    spec: Struct({
      failurePolicy: Schema.Literals(["Fail", "Ignore"]),
      matchConditions: optional(List(NamedExpression)),
      matchConstraints: AdmissionMatchResources,
      paramKind: optional(Struct({ apiVersion: String, kind: String })),
      validations: List(Struct({ expression: String, message: String })),
      variables: optional(List(NamedExpression)),
    }),
  }
);
const ValidatingAdmissionPolicyBinding = resource(
  admissionApi,
  "ValidatingAdmissionPolicyBinding",
  {
    spec: Struct({
      matchResources: optional(AdmissionMatchResources),
      paramRef: optional(
        Struct({
          name: String,
          namespace: optional(String),
          parameterNotFoundAction: Schema.Literals(["Allow", "Deny"]),
        })
      ),
      policyName: String,
      validationActions: List(Schema.Literals(["Deny", "Warn", "Audit"])),
    }),
  }
);
const PriorityClass = resource("scheduling.k8s.io/v1", "PriorityClass", {
  description: optional(String),
  preemptionPolicy: optional(
    Schema.Literals(["Never", "PreemptLowerPriority"])
  ),
  value: Int,
});
const MutatingAdmissionPolicy = resource(
  admissionApi,
  "MutatingAdmissionPolicy",
  {
    spec: Struct({
      failurePolicy: Schema.Literals(["Fail", "Ignore"]),
      matchConditions: optional(List(NamedExpression)),
      matchConstraints: AdmissionMatchResources,
      mutations: List(
        Struct({
          jsonPatch: Struct({ expression: String }),
          patchType: Literal("JSONPatch"),
        })
      ),
      reinvocationPolicy: Schema.Literals(["Never", "IfNeeded"]),
    }),
  }
);
const MutatingAdmissionPolicyBinding = resource(
  admissionApi,
  "MutatingAdmissionPolicyBinding",
  { spec: Struct({ policyName: String }) }
);

const probeTiming = {
  failureThreshold: optional(Int),
  periodSeconds: optional(Int),
  timeoutSeconds: optional(Int),
};
const Probe = Schema.Union([
  Struct({
    ...probeTiming,
    httpGet: Struct({ path: String, port: NamedPort }),
  }),
  Struct({ ...probeTiming, tcpSocket: Struct({ port: NamedPort }) }),
]);
const Env = Schema.Union([
  Struct({ name: String, value: optional(String) }),
  Struct({
    name: String,
    valueFrom: Schema.Union([
      Struct({ configMapKeyRef: PodKeyRef }),
      Struct({ secretKeyRef: PodKeyRef }),
      Struct({ fieldRef: Struct({ fieldPath: String }) }),
    ]),
  }),
]);
const SecurityProfile = Struct({
  localhostProfile: optional(String),
  type: String,
});
const Resources = Struct({
  limits: optional(StringMap),
  requests: optional(StringMap),
});
const EnvSourceRef = Struct({ name: String, optional: optional(Boolean) });
const Container = Struct({
  args: optional(Strings),
  command: optional(Strings),
  env: optional(List(Env)),
  envFrom: optional(
    List(
      Schema.Union([
        Struct({ configMapRef: EnvSourceRef }),
        Struct({ secretRef: EnvSourceRef }),
      ])
    )
  ),
  image: String,
  imagePullPolicy: optional(String),
  livenessProbe: optional(Probe),
  name: String,
  ports: optional(List(Struct({ containerPort: Int, name: String }))),
  readinessProbe: optional(Probe),
  resources: optional(Resources),
  securityContext: optional(
    Struct({
      allowPrivilegeEscalation: optional(Boolean),
      capabilities: optional(Struct({ drop: Strings })),
      privileged: optional(Boolean),
      readOnlyRootFilesystem: optional(Boolean),
      runAsGroup: optional(Int),
      runAsNonRoot: optional(Boolean),
      runAsUser: optional(Int),
    })
  ),
  startupProbe: optional(Probe),
  volumeMounts: optional(
    List(
      Struct({
        mountPath: String,
        name: String,
        readOnly: optional(Boolean),
        recursiveReadOnly: optional(Literal("Enabled")),
        subPath: optional(String),
      })
    )
  ),
  workingDir: optional(String),
});
const PodMetadata = Struct({
  annotations: optional(StringMap),
  labels: StringMap,
});
const PodSpec = Struct({
  // Only a soft node preference: a required term would stop a workload
  // moving to another node when its usual one is lost.
  affinity: optional(
    Struct({
      nodeAffinity: Struct({
        preferredDuringSchedulingIgnoredDuringExecution: List(
          Struct({
            preference: Struct({
              matchExpressions: selectorRequirements(labelRequirements),
            }),
            weight: Int,
          })
        ),
      }),
    })
  ),
  automountServiceAccountToken: optional(Boolean),
  containers: Schema.NonEmptyArray(Container),
  enableServiceLinks: optional(Boolean),
  hostPID: optional(Boolean),
  initContainers: optional(Schema.NonEmptyArray(Container)),
  nodeSelector: optional(StringMap),
  priorityClassName: optional(String),
  restartPolicy: optional(String),
  runtimeClassName: optional(String),
  securityContext: optional(
    Struct({
      appArmorProfile: optional(SecurityProfile),
      fsGroup: optional(Int),
      fsGroupChangePolicy: optional(String),
      runAsGroup: optional(Int),
      runAsNonRoot: optional(Boolean),
      runAsUser: optional(Int),
      seccompProfile: SecurityProfile,
    })
  ),
  serviceAccountName: optional(String),
  terminationGracePeriodSeconds: optional(Int),
  tolerations: optional(
    List(
      Struct({
        effect: String,
        key: String,
        operator: optional(Schema.Literals(["Equal", "Exists"])),
        tolerationSeconds: optional(Int),
      })
    )
  ),
  topologySpreadConstraints: optional(
    List(
      Struct({
        labelSelector: Selector,
        maxSkew: Int,
        topologyKey: String,
        whenUnsatisfiable: Schema.Literals(["DoNotSchedule", "ScheduleAnyway"]),
      })
    )
  ),
  volumes: optional(
    List(
      Schema.Union([
        Struct({
          emptyDir: Struct({
            medium: optional(String),
            sizeLimit: optional(String),
          }),
          name: String,
        }),
        Struct({
          configMap: Struct({
            defaultMode: optional(Int),
            name: String,
            optional: optional(Boolean),
          }),
          name: String,
        }),
        Struct({
          hostPath: Struct({ path: String, type: String }),
          name: String,
        }),
        Struct({
          image: Struct({
            pullPolicy: Literal("IfNotPresent"),
            reference: String,
          }),
          name: String,
        }),
        Struct({
          name: String,
          persistentVolumeClaim: Struct({
            claimName: String,
            readOnly: optional(Boolean),
          }),
        }),
        Struct({
          name: String,
          projected: Struct({
            sources: List(
              Struct({
                secret: Struct({
                  items: List(Struct({ key: String, path: String })),
                  name: String,
                  optional: optional(Boolean),
                }),
              })
            ),
          }),
        }),
        Struct({
          name: String,
          secret: Struct({
            defaultMode: optional(Int),
            items: optional(List(Struct({ key: String, path: String }))),
            optional: optional(Boolean),
            secretName: String,
          }),
        }),
      ])
    )
  ),
});
const PodTemplate = Struct({ metadata: PodMetadata, spec: PodSpec });
const workloadFields = { selector: Selector, template: PodTemplate };
const Deployment = resource("apps/v1", "Deployment", {
  spec: Struct({
    replicas: optional(Int),
    strategy: optional(Struct({ type: Literal("Recreate") })),
    ...workloadFields,
  }),
});
const Lease = resource("coordination.k8s.io/v1", "Lease", {});
const StatefulSet = resource("apps/v1", "StatefulSet", {
  spec: Struct({
    persistentVolumeClaimRetentionPolicy: optional(
      Struct({
        whenDeleted: optional(Schema.Literals(["Delete", "Retain"])),
        whenScaled: optional(Schema.Literals(["Delete", "Retain"])),
      })
    ),
    podManagementPolicy: optional(Literal("Parallel")),
    replicas: Int,
    serviceName: String,
    ...workloadFields,
    volumeClaimTemplates: optional(
      List(Struct({ metadata: Metadata, spec: ClaimSpec }))
    ),
  }),
});
const DaemonSet = resource("apps/v1", "DaemonSet", {
  spec: Struct({ ...workloadFields, updateStrategy: Struct({ type: String }) }),
});
const PodDisruptionBudget = resource("policy/v1", "PodDisruptionBudget", {
  spec: Struct({
    maxUnavailable: optional(NamedPort),
    minAvailable: optional(NamedPort),
    selector: Selector,
    unhealthyPodEvictionPolicy: Schema.Literals([
      "IfHealthyBudget",
      "AlwaysAllow",
    ]),
  }),
});
const CronJob = resource("batch/v1", "CronJob", {
  spec: Struct({
    concurrencyPolicy: optional(
      Schema.Literals(["Allow", "Forbid", "Replace"])
    ),
    failedJobsHistoryLimit: optional(Int),
    jobTemplate: Struct({
      metadata: optional(PodMetadata),
      spec: Struct({
        activeDeadlineSeconds: optional(Int),
        backoffLimit: optional(Int),
        podFailurePolicy: optional(
          Struct({
            rules: List(
              Struct({
                action: Literal("FailJob"),
                onExitCodes: Struct({
                  containerName: String,
                  operator: Literal("In"),
                  values: List(Int),
                }),
              })
            ),
          })
        ),
        template: Struct({ metadata: optional(PodMetadata), spec: PodSpec }),
        ttlSecondsAfterFinished: optional(Int),
      }),
    }),
    schedule: String,
    startingDeadlineSeconds: optional(Int),
    successfulJobsHistoryLimit: optional(Int),
    suspend: optional(Boolean),
    timeZone: optional(String),
  }),
});
const cnpgApi = "postgresql.cnpg.io";
const CnpgSecretKeyRef = Struct({ key: String, name: String });
const BarmanEncryption = Schema.Literals(["AES256", "aws:kms"]);
const BarmanObjectStore = resource("barmancloud.cnpg.io/v1", "ObjectStore", {
  spec: Struct({
    configuration: Struct({
      data: Struct({
        compression: String,
        encryption: BarmanEncryption,
        jobs: Int,
      }),
      destinationPath: String,
      endpointURL: String,
      s3Credentials: Struct({
        accessKeyId: CnpgSecretKeyRef,
        secretAccessKey: CnpgSecretKeyRef,
      }),
      wal: Struct({
        compression: String,
        encryption: BarmanEncryption,
        maxParallel: Int,
      }),
    }),
    instanceSidecarConfiguration: Struct({ env: List(Env) }),
    retentionPolicy: String,
  }),
});
const CnpgCluster = resource(`${cnpgApi}/v1`, "Cluster", {
  spec: Struct({
    affinity: Struct({
      enablePodAntiAffinity: optional(Boolean),
      nodeSelector: optional(StringMap),
      podAntiAffinityType: optional(Schema.Literals(["preferred", "required"])),
      topologyKey: optional(String),
    }),
    bootstrap: Struct({ initdb: Struct({ dataChecksums: Boolean }) }),
    enableSuperuserAccess: Boolean,
    imageCatalogRef: Struct({
      apiGroup: Literal(cnpgApi),
      kind: Literal("ClusterImageCatalog"),
      major: Int,
      name: String,
    }),
    instances: Int,
    managed: Struct({
      roles: List(
        Struct({
          connectionLimit: Int,
          login: Boolean,
          name: String,
          passwordSecret: Struct({ name: String }),
          superuser: Boolean,
        })
      ),
    }),
    plugins: optional(
      List(
        Struct({ isWALArchiver: Boolean, name: String, parameters: StringMap })
      )
    ),
    postgresql: Struct({
      extensions: List(
        Struct({ image: optional(Struct({ reference: String })), name: String })
      ),
      parameters: optional(StringMap),
      shared_preload_libraries: Strings,
      synchronous: optional(
        Struct({
          dataDurability: Schema.Literals(["required", "preferred"]),
          method: Schema.Literals(["any", "first"]),
          number: Int,
        })
      ),
    }),
    priorityClassName: String,
    resources: Resources,
    storage: Struct({ size: String, storageClass: String }),
  }),
});

const CnpgScheduledBackup = resource(`${cnpgApi}/v1`, "ScheduledBackup", {
  spec: Struct({
    backupOwnerReference: Schema.Literals(["none", "self", "cluster"]),
    cluster: Struct({ name: String }),
    immediate: Boolean,
    method: Literal("plugin"),
    pluginConfiguration: Struct({ name: String }),
    schedule: String,
    target: Schema.Literals(["primary", "prefer-standby"]),
  }),
});

const CnpgPooler = resource(`${cnpgApi}/v1`, "Pooler", {
  spec: Struct({
    cluster: Struct({ name: String }),
    instances: Int,
    pgbouncer: Struct({
      parameters: StringMap,
      poolMode: Schema.Literals(["session", "transaction", "statement"]),
    }),
    template: Struct({
      spec: Struct({
        containers: Schema.NonEmptyArray(
          Struct({ name: String, resources: Resources })
        ),
        priorityClassName: String,
        topologySpreadConstraints: List(
          Struct({
            labelSelector: Selector,
            maxSkew: Int,
            topologyKey: String,
            whenUnsatisfiable: Schema.Literals([
              "DoNotSchedule",
              "ScheduleAnyway",
            ]),
          })
        ),
      }),
    }),
    type: Schema.Literals(["rw", "ro", "r"]),
  }),
});

const ClusterImagePolicy = resource(
  "policy.sigstore.dev/v1beta1",
  "ClusterImagePolicy",
  {
    spec: Struct({
      authorities: List(
        Struct({
          ctlog: Struct({ url: String }),
          keyless: Struct({
            identities: List(Struct({ issuer: String, subject: String })),
            url: String,
          }),
        })
      ),
      images: List(Struct({ glob: String })),
    }),
  }
);

const StorageClass = resource("storage.k8s.io/v1", "StorageClass", {
  allowVolumeExpansion: optional(Boolean),
  parameters: optional(StringMap),
  provisioner: String,
  reclaimPolicy: optional(Schema.Literals(["Delete", "Retain"])),
  volumeBindingMode: optional(
    Schema.Literals(["Immediate", "WaitForFirstConsumer"])
  ),
});

const LonghornRecurringJob = resource("longhorn.io/v1beta2", "RecurringJob", {
  spec: Struct({
    concurrency: Int,
    cron: String,
    groups: optional(Strings),
    labels: optional(StringMap),
    name: String,
    parameters: optional(StringMap),
    retain: Int,
    task: Schema.Literals([
      "backup",
      "backup-force-create",
      "filesystem-trim",
      "snapshot",
      "snapshot-cleanup",
      "snapshot-delete",
      "snapshot-force-create",
      "system-backup",
    ]),
  }),
});

const Manifest = Schema.Union([
  Kustomization,
  PersistentVolume,
  PersistentVolumeClaim,
  StorageClass,
  LonghornRecurringJob,
  Namespace,
  ServiceAccount,
  ConfigMap,
  ServiceAccountToken,
  RuntimeClass,
  Service,
  Ingress,
  NetworkPolicy,
  ExternalSecret,
  ClusterSecretStore,
  ClusterRole,
  Role,
  ClusterRoleBinding,
  RoleBinding,
  ValidatingAdmissionPolicy,
  ValidatingAdmissionPolicyBinding,
  MutatingAdmissionPolicy,
  MutatingAdmissionPolicyBinding,
  PriorityClass,
  Deployment,
  Lease,
  StatefulSet,
  DaemonSet,
  PodDisruptionBudget,
  CronJob,
  BarmanObjectStore,
  CnpgCluster,
  CnpgScheduledBackup,
  CnpgPooler,
  ClusterImagePolicy,
]);
export const ManifestDocuments = Schema.NonEmptyArray(Manifest);
export type ManifestBundle = Readonly<
  Record<`${string}.yaml`, typeof ManifestDocuments.Type>
>;

export type CronJobManifest = typeof CronJob.Type;

export const kustomization = (
  fields: Omit<typeof Kustomization.Type, "apiVersion" | "kind" | "components">
): typeof Kustomization.Type => ({
  apiVersion: "kustomize.config.k8s.io/v1beta1",
  kind: "Kustomization",
  ...fields,
  components: ["../../components/labels"],
});

export const dnsEgress = {
  ports: [
    { port: 53, protocol: "UDP" },
    { port: 53, protocol: "TCP" },
  ],
  to: [
    {
      namespaceSelector: {
        matchLabels: { "kubernetes.io/metadata.name": "kube-system" },
      },
      podSelector: { matchLabels: { "k8s-app": "kube-dns" } },
    },
  ],
} as const;

// Excludes the LAN, cluster, link-local and tailnet ranges.
export const publicInternet = {
  ipBlock: {
    cidr: "0.0.0.0/0",
    except: [
      "10.0.0.0/8",
      "172.16.0.0/12",
      "192.168.0.0/16",
      "169.254.0.0/16",
      "100.64.0.0/10",
    ],
  },
} as const;

export const externalSecret = (
  name: string,
  namespace: string,
  item: string,
  keys: readonly (string | readonly [secretKey: string, field: string])[]
): typeof ExternalSecret.Type => {
  const data = keys.map((entry) => {
    const [secretKey, field] =
      typeof entry === "string" ? [entry, entry] : entry;
    return { remoteRef: { key: `${item}/${field}` }, secretKey };
  });
  return {
    apiVersion: "external-secrets.io/v1",
    kind: "ExternalSecret",
    metadata: { name, namespace },
    spec: {
      data,
      refreshInterval: "24h",
      secretStoreRef: { kind: "ClusterSecretStore", name: "onepassword" },
      target: {
        creationPolicy: "Owner",
        name,
        template: {
          data: Object.fromEntries(
            data.map(({ secretKey }) => [
              secretKey,
              `{{ .${secretKey} | trim }}`,
            ])
          ),
          engineVersion: "v2",
        },
      },
    },
  };
};

export const tailnetIngress = (
  name: string,
  namespace: string
): typeof Ingress.Type => ({
  apiVersion: "networking.k8s.io/v1",
  kind: "Ingress",
  metadata: {
    annotations: {
      "tailscale.com/proxy-group": "homelab-ingress",
      "tailscale.com/tags": "tag:k8s-operator",
    },
    name,
    namespace,
  },
  spec: {
    defaultBackend: { service: { name, port: { number: 80 } } },
    ingressClassName: "tailscale",
    tls: [{ hosts: [name] }],
  },
});
