import {
  personalBackups,
  personalWorkloads,
} from "../../apps/console/server/src/personal-scope.ts";

const rb = "rbac.authorization.k8s.io";
const publishers = [
  {
    configMap: "console-overview-evidence",
    flag: "CONSOLE_OVERVIEW_PUBLISH_ONLY",
    name: "console-personal-overview",
    schedule: "* * * * *",
  },
  {
    configMap: "console-fleet-snapshot",
    flag: "CONSOLE_FLEET_PUBLISHER_ONLY",
    name: "console-personal-fleet",
    schedule: "*/5 * * * *",
  },
] as const;

// agents-egress-default excludes this label, and no base policy selects it, so
// only the policy below applies.
const label = "console-personal-publisher";

const bound = (name: string, namespace: string, rules: readonly object[]) => [
  {
    apiVersion: `${rb}/v1`,
    kind: "Role",
    metadata: { name, namespace },
    rules,
  },
  {
    apiVersion: `${rb}/v1`,
    kind: "RoleBinding",
    metadata: { name, namespace },
    roleRef: { apiGroup: rb, kind: "Role", name },
    subjects: [{ kind: "ServiceAccount", name, namespace: "agents" }],
  },
];

const get = (
  apiGroup: string,
  resource: string,
  resourceNames: readonly string[]
) =>
  resourceNames.length === 0
    ? []
    : [
        {
          apiGroups: [apiGroup],
          resourceNames,
          resources: [resource],
          verbs: ["get"],
        },
      ];

const workloadRules = (namespace: string) =>
  ["deployments", "statefulsets"].flatMap((resource) =>
    get(
      "apps",
      resource,
      personalWorkloads
        .filter(
          (entry) =>
            entry.namespace === namespace && entry.resource === resource
        )
        .map(({ name }) => name)
    )
  );

const backupRules = (namespace: string) =>
  get(
    "batch",
    "cronjobs",
    personalBackups
      .filter((entry) => entry.namespace === namespace)
      .flatMap(({ backup, restore, verify }) =>
        [backup, verify, restore].flatMap((run) => (run ? [run.name] : []))
      )
  );

const publisherManifests = ({
  configMap,
  flag,
  name,
  schedule,
}: (typeof publishers)[number]) => {
  const readsBackups = name === "console-personal-overview";
  const rules = (namespace: string) => [
    ...(readsBackups ? backupRules(namespace) : []),
    ...workloadRules(namespace),
  ];
  return [
    {
      apiVersion: "v1",
      kind: "ServiceAccount",
      metadata: { name, namespace: "agents" },
    },
    ...bound(name, "agents", [
      ...rules("agents"),
      {
        apiGroups: [""],
        resourceNames: [configMap],
        resources: ["configmaps"],
        verbs: ["patch"],
      },
    ]),
    ...(readsBackups ? bound(name, "database", rules("database")) : []),
    {
      apiVersion: "batch/v1",
      kind: "CronJob",
      metadata: { name, namespace: "agents" },
      spec: {
        concurrencyPolicy: "Forbid",
        failedJobsHistoryLimit: 2,
        jobTemplate: {
          spec: {
            activeDeadlineSeconds: 50,
            backoffLimit: 0,
            template: {
              metadata: { labels: { app: label } },
              spec: {
                automountServiceAccountToken: true,
                containers: [
                  {
                    env: [
                      { name: flag, value: "true" },
                      { name: "CONSOLE_PUBLISH_SCOPE", value: "personal" },
                    ],
                    image: "ghcr.io/gwkline/homelab/console:latest",
                    name: "publisher",
                    resources: {
                      limits: { cpu: "250m", memory: "128Mi" },
                      requests: { cpu: "25m", memory: "32Mi" },
                    },
                    securityContext: {
                      allowPrivilegeEscalation: false,
                      capabilities: { drop: ["ALL"] },
                      readOnlyRootFilesystem: true,
                    },
                  },
                ],
                enableServiceLinks: false,
                restartPolicy: "Never",
                securityContext: {
                  runAsNonRoot: true,
                  runAsUser: 1000,
                  seccompProfile: { type: "RuntimeDefault" },
                },
                serviceAccountName: name,
              },
            },
          },
        },
        schedule,
        startingDeadlineSeconds: 30,
        successfulJobsHistoryLimit: 1,
        suspend: true,
      },
    },
    {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: {
        labels: { "homelab.gwkline.io/kube-api-egress": "true" },
        name,
        namespace: "agents",
      },
      spec: {
        egress: [
          {
            ports: [
              { port: 443, protocol: "TCP" },
              { port: 6443, protocol: "TCP" },
            ],
            to: [
              "10.43.0.1/32",
              "127.0.0.2/32",
              "127.0.0.3/32",
              "127.0.0.4/32",
              "127.0.0.5/32",
            ].map((cidr) => ({ ipBlock: { cidr } })),
          },
          {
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
          },
        ],
        podSelector: { matchLabels: { app: label } },
        policyTypes: ["Egress"],
      },
    },
  ];
};

export const personalManifests = {
  // NAS is installed separately, so its grant cannot block the trial.
  "nas-rbac.yaml": bound(
    "console-personal-overview",
    "backup",
    backupRules("backup")
  ),
  "publishers.yaml": publishers.flatMap(publisherManifests),
};
