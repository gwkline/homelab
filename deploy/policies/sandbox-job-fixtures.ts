import { Effect } from "effect";

import { job as buildEgressJob } from "../../tools/egress-smoke/src/job.ts";
import {
  buildNewJobManifest,
  OPS_IMAGE,
} from "../../tools/new-job/src/manifest.ts";
import { renderManifest } from "../../tools/new-job/src/yaml.ts";

const name = "manifest-smoke-job-admission";
const asAgent = [
  `--as=system:serviceaccount:sandbox:${name}`,
  "--as-group=system:serviceaccounts",
  "--as-group=system:serviceaccounts:sandbox",
  "--as-group=system:authenticated",
];
const rbacApi = "rbac.authorization.k8s.io/v1";
export const sandboxJobCanaryFinalizer = "manifest-smoke.homelab/cleanup";
const removeCanaryFinalizer = JSON.stringify([
  {
    op: "test",
    path: "/metadata/finalizers",
    value: [sandboxJobCanaryFinalizer],
  },
  { op: "remove", path: "/metadata/finalizers" },
]);

export const sandboxJobFixtureRbac = JSON.stringify({
  apiVersion: "v1",
  items: [
    {
      apiVersion: "v1",
      automountServiceAccountToken: false,
      kind: "ServiceAccount",
      metadata: { name, namespace: "sandbox" },
    },
    ...["sandbox", "work"].flatMap((namespace) => [
      {
        apiVersion: rbacApi,
        kind: "Role",
        metadata: { name, namespace },
        rules: [
          {
            apiGroups: ["batch"],
            resources: ["jobs"],
            verbs: ["create", "get", "patch"],
          },
        ],
      },
      {
        apiVersion: rbacApi,
        kind: "RoleBinding",
        metadata: { name, namespace },
        roleRef: { apiGroup: "rbac.authorization.k8s.io", kind: "Role", name },
        subjects: [{ kind: "ServiceAccount", name, namespace: "sandbox" }],
      },
    ]),
  ],
  kind: "List",
});

const container = {
  image: OPS_IMAGE,
  name: "worker",
  resources: { limits: { cpu: "4000m", memory: "8192Mi" } },
  securityContext: {
    allowPrivilegeEscalation: false,
    capabilities: { drop: ["ALL"] },
  },
};
const pod = {
  automountServiceAccountToken: false,
  containers: [container],
  restartPolicy: "Never",
  securityContext: {
    runAsNonRoot: true,
    seccompProfile: { type: "RuntimeDefault" },
  },
};
const job = (id: string, overrides: object, namespace = "sandbox") =>
  JSON.stringify({
    apiVersion: "batch/v1",
    kind: "Job",
    metadata: { name: `${name}-${id}`, namespace },
    spec: { template: { spec: { ...pod, ...overrides } } },
  });

const secret = { name: "secret", secret: { secretName: "fixture" } };
const projectedSecret = {
  name: "secret",
  projected: { sources: [{ secret: { name: "fixture" } }] },
};
const mount = { mountPath: "/fixture", name: "secret" };
const init = { ...container, name: "init" };
const hostNamespaces = "cannot use hostPID, hostIPC, or hostNetwork";
const privilege = "cannot use privileged mode or allow privilege escalation";
const image = "must use SHA-256 digest-pinned images";
const ceilings = "limits cannot exceed 4 CPU or 8 GiB";
const denied = [
  [
    "host-path",
    { volumes: [{ hostPath: { path: "/fixture" }, name: "data" }] },
    "hostPath is forbidden",
  ],
  ["host-pid", { hostPID: true }, hostNamespaces],
  ["host-ipc", { hostIPC: true }, hostNamespaces],
  ["host-network", { hostNetwork: true }, hostNamespaces],
  [
    "host-port",
    {
      containers: [
        { ...container, ports: [{ containerPort: 8080, hostPort: 8080 }] },
      ],
    },
    "cannot use host ports",
  ],
  [
    "other-volume",
    {
      volumes: [
        { name: "data", persistentVolumeClaim: { claimName: "fixture" } },
      ],
    },
    "allow only emptyDir, configMap, downwardAPI, projected, or secret volumes",
  ],
  [
    "other-account",
    { serviceAccountName: "fixture" },
    "can use only the default ServiceAccount",
  ],
  [
    "account-alias",
    { serviceAccount: "fixture" },
    "can use only the default ServiceAccount",
  ],
  [
    "automount-on",
    { automountServiceAccountToken: true },
    "must set automountServiceAccountToken: false",
  ],
  [
    "automount-omitted",
    { automountServiceAccountToken: undefined },
    "must set automountServiceAccountToken: false",
  ],
  [
    "token-projection",
    {
      volumes: [
        {
          name: "token",
          projected: { sources: [{ serviceAccountToken: { path: "token" } }] },
        },
      ],
    },
    "ServiceAccount token projections are forbidden",
  ],
  [
    "privileged",
    { containers: [{ ...container, securityContext: { privileged: true } }] },
    privilege,
  ],
  [
    "escalation",
    {
      initContainers: [
        { ...init, securityContext: { allowPrivilegeEscalation: true } },
      ],
    },
    privilege,
  ],
  [
    "tag-only",
    {
      containers: [
        { ...container, image: "ghcr.io/gwkline/homelab/ops:latest" },
      ],
    },
    image,
  ],
  [
    "wrong-registry",
    {
      initContainers: [
        { ...init, image: OPS_IMAGE.replace("ghcr.io", "example.com") },
      ],
    },
    image,
  ],
  [
    "no-limits",
    { containers: [{ ...container, resources: undefined }] },
    "must set positive CPU and memory limits",
  ],
  [
    "missing-cpu",
    {
      containers: [{ ...container, resources: { limits: { memory: "1Gi" } } }],
    },
    "must set positive CPU and memory limits",
  ],
  [
    "zero-cpu",
    {
      containers: [
        { ...container, resources: { limits: { cpu: "0", memory: "1Gi" } } },
      ],
    },
    "must set positive CPU and memory limits",
  ],
  [
    "zero-memory",
    {
      initContainers: [
        { ...init, resources: { limits: { cpu: "1", memory: "0" } } },
      ],
    },
    "must set positive CPU and memory limits",
  ],
  [
    "too-much-cpu",
    {
      containers: [
        {
          ...container,
          resources: { limits: { cpu: "4001m", memory: "1Gi" } },
        },
      ],
    },
    ceilings,
  ],
  [
    "too-much-memory",
    {
      initContainers: [
        { ...init, resources: { limits: { cpu: "1", memory: "8193Mi" } } },
      ],
    },
    ceilings,
  ],
  [
    "writable-secret",
    {
      containers: [{ ...container, volumeMounts: [mount] }],
      volumes: [secret],
    },
    "must mount secret volumes read-only",
  ],
  [
    "writable-projection",
    {
      initContainers: [
        { ...init, volumeMounts: [{ ...mount, readOnly: false }] },
      ],
      volumes: [projectedSecret],
    },
    "must mount secret volumes read-only",
  ],
] as const;

interface Probe {
  readonly id: string;
  readonly args: readonly string[];
  readonly stdin?: string;
  readonly denial?: string | undefined;
}

const apply = (id: string, stdin: string, denial?: string): Probe => ({
  args: ["apply", "--server-side", "--dry-run=server", "-f", "-", ...asAgent],
  denial,
  id,
  stdin,
});

export const sandboxJobProbes = Effect.gen(function* sandboxJobProbes() {
  const newJob = yield* buildNewJobManifest({
    command: "true",
    name: `${name}-new-job`,
    print: true,
    repo: "gwkline/homelab",
  });
  const egressJob = yield* buildEgressJob("sandbox", "192.0.2.1", "443");
  const bypassJob = job("operator", { automountServiceAccountToken: true });
  return [
    apply("new-job", renderManifest(newJob)),
    apply("egress-smoke", egressJob),
    apply("minimal", job("minimal", {})),
    apply(
      "projected-read-only",
      job("projected-read-only", {
        initContainers: [
          { ...init, volumeMounts: [{ ...mount, readOnly: true }] },
        ],
        serviceAccountName: "default",
        volumes: [projectedSecret],
      })
    ),
    apply(
      "outside-sandbox",
      job("outside-sandbox", { automountServiceAccountToken: true }, "work")
    ),
    ...denied.map(([id, overrides, denial]) =>
      apply(id, job(id, overrides), denial)
    ),
    {
      ...apply("break-glass", bypassJob),
      args: [
        "apply",
        "--server-side",
        "--dry-run=server",
        "-f",
        "-",
        "--as=fixture-operator",
        "--as-group=system:masters",
      ],
    },
    {
      args: [
        "patch",
        "job/manifest-smoke-canary",
        "-n",
        "sandbox",
        "--type=json",
        "-p",
        removeCanaryFinalizer,
        ...asAgent,
      ],
      id: "finalizer-removal",
    },
  ] satisfies readonly Probe[];
});

export const sandboxJobProbePassed = (
  probe: Probe,
  result: { readonly exitCode: number; readonly stderr: string }
): boolean =>
  probe.denial === undefined
    ? result.exitCode === 0
    : result.exitCode !== 0 &&
      result.stderr.includes("sandbox-job-admission") &&
      result.stderr.includes(probe.denial);
