// Offline contract for Console registration and Panel data retention.
// It renders only; it never contacts the configured cluster.
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Process, expectSuccess } from "@homelab/process";
import { ProcessLive } from "@homelab/process/live";
import { Effect, FileSystem, Layer, Predicate } from "effect";
import { assert } from "vitest";
import YAML from "yaml";

import { deployerTargets } from "../../../tools/apps-iac/src/deployer-boundary.ts";

const REPO_ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const liveLayer = ProcessLive.pipe(Layer.provideMerge(NodeServices.layer));

interface K8sObject {
  readonly kind?: string;
  readonly metadata?: {
    readonly name?: string;
    readonly namespace?: string;
  };
  readonly roleRef?: {
    readonly kind?: string;
    readonly name?: string;
  };
  readonly rules?: readonly unknown[];
  readonly spec?: Record<string, unknown>;
  readonly subjects?: readonly unknown[];
}

const isK8sObject = (value: unknown): value is K8sObject =>
  Predicate.isObject(value);

const asArray = (value: unknown): readonly unknown[] =>
  Array.isArray(value) ? value : [];

const asObject = (value: unknown): Record<string, unknown> =>
  Predicate.isObject(value) ? (value as Record<string, unknown>) : {};

const asStringArray = (value: unknown): string[] =>
  asArray(value).filter((item): item is string => typeof item === "string");

const renderKustomize = Effect.fn("renderKustomize")(function* renderKustomize(
  dir: string
) {
  const proc = yield* Process;
  const result = yield* proc
    .run({
      args: ["kustomize", dir],
      command: "kubectl",
      cwd: REPO_ROOT,
      env: { KUBECONFIG: "/dev/null" },
      maxOutputBytes: 16 * 1024 * 1024,
    })
    .pipe(Effect.flatMap(expectSuccess));
  const docs: readonly K8sObject[] = YAML.parseAllDocuments(result.stdout)
    .map((doc) => doc.toJS() as unknown)
    .filter(isK8sObject);
  return docs;
});

const renderHome = Effect.runSync(
  Effect.cached(renderKustomize("clusters/home"))
);

const CONSOLE_SUBJECT = [
  { kind: "ServiceAccount", name: "console", namespace: "agents" },
];

const EXPECTED_READER_RULES = [
  {
    apiGroups: [""],
    resources: ["events", "namespaces", "nodes", "pods", "services"],
    verbs: ["list", "watch"],
  },
  {
    apiGroups: ["apps"],
    resources: ["deployments", "replicasets", "statefulsets"],
    verbs: ["list", "watch"],
  },
  {
    apiGroups: ["batch"],
    resources: ["cronjobs", "jobs"],
    verbs: ["list", "watch"],
  },
  {
    apiGroups: ["external-secrets.io"],
    resources: ["clustersecretstores"],
    verbs: ["list"],
  },
  {
    apiGroups: ["external-secrets.io"],
    resources: ["externalsecrets"],
    verbs: ["list", "watch"],
  },
  {
    apiGroups: ["networking.k8s.io"],
    resources: ["ingresses"],
    verbs: ["list", "watch"],
  },
];

const EXPECTED_BINDINGS = [
  [
    "ClusterRoleBinding",
    null,
    "ClusterRole",
    "console-reader",
    CONSOLE_SUBJECT,
  ],
  ["RoleBinding", "agents", "ClusterRole", "console-logs", CONSOLE_SUBJECT],
  [
    "RoleBinding",
    "console-audit",
    "Role",
    "console-knowledge-audit",
    CONSOLE_SUBJECT,
  ],
  ["RoleBinding", "sandbox", "ClusterRole", "console-logs", CONSOLE_SUBJECT],
];

const normalizeRules = (rules: readonly unknown[]) =>
  rules
    .map((rule) => {
      const r = asObject(rule);
      return {
        apiGroups: asStringArray(r.apiGroups).toSorted(),
        resources: asStringArray(r.resources).toSorted(),
        verbs: asStringArray(r.verbs).toSorted(),
      };
    })
    .toSorted((a, b) => {
      const groupCmp = (a.apiGroups[0] ?? "").localeCompare(
        b.apiGroups[0] ?? ""
      );
      if (groupCmp !== 0) {
        return groupCmp;
      }
      return (a.resources[0] ?? "").localeCompare(b.resources[0] ?? "");
    });

const compareBindings = (
  a: readonly unknown[],
  b: readonly unknown[]
): number => JSON.stringify(a).localeCompare(JSON.stringify(b));

const isConsoleSubject = (subject: unknown): boolean => {
  const s = asObject(subject);
  return (
    s.kind === "ServiceAccount" &&
    s.name === "console" &&
    s.namespace === "agents"
  );
};

const checkRetiredWorkloads = (docs: readonly K8sObject[]): string[] => {
  const retiredChecks: readonly [string, string, string][] = [
    ["Deployment", "agents", "panel"],
    ["Service", "agents", "panel-http"],
    ["Ingress", "agents", "panel"],
    ["CronJob", "agents", "factory-stats-snapshot"],
  ];
  return retiredChecks
    .filter(([kind, namespace, name]) =>
      docs.some(
        (doc) =>
          doc.kind === kind &&
          doc.metadata?.namespace === namespace &&
          doc.metadata?.name === name
      )
    )
    .map(
      ([kind, namespace, name]) =>
        `retired ${kind} ${namespace}/${name} still rendered`
    );
};

const checkConsoleWorkloads = (docs: readonly K8sObject[]): string[] => {
  const violations: string[] = [];
  const hasConsoleDeployment = docs.some((doc) => {
    if (
      doc.kind !== "Deployment" ||
      doc.metadata?.namespace !== "agents" ||
      doc.metadata?.name !== "console"
    ) {
      return false;
    }
    const podSpec = asObject(asObject(asObject(doc.spec).template).spec);
    if (podSpec.serviceAccountName !== "console") {
      return false;
    }
    return asArray(podSpec.containers).some((container) => {
      const c = asObject(container);
      return (
        c.name === "console" &&
        c.image === "ghcr.io/gwkline/homelab/console:latest" &&
        asObject(asObject(c.readinessProbe).httpGet).path === "/readyz" &&
        asObject(asObject(c.livenessProbe).httpGet).path === "/healthz"
      );
    });
  });
  if (!hasConsoleDeployment) {
    violations.push("missing or invalid agents/console Deployment");
  }

  const hasConsoleService = docs.some(
    (doc) =>
      doc.kind === "Service" &&
      doc.metadata?.namespace === "agents" &&
      doc.metadata?.name === "console-http" &&
      asObject(asArray(asObject(doc.spec).ports)[0]).port === 8788
  );
  if (!hasConsoleService) {
    violations.push("missing or invalid agents/console-http Service");
  }

  const hasConsoleIngress = docs.some((doc) => {
    if (
      doc.kind !== "Ingress" ||
      doc.metadata?.namespace !== "agents" ||
      doc.metadata?.name !== "console"
    ) {
      return false;
    }
    const spec = asObject(doc.spec);
    return (
      isDeepStrictEqual(asObject(asArray(spec.tls)[0]).hosts, ["console"]) &&
      asObject(asObject(spec.defaultBackend).service).name === "console-http"
    );
  });
  if (!hasConsoleIngress) {
    violations.push("missing or invalid agents/console Ingress");
  }
  return violations;
};

const checkConsoleRbac = (docs: readonly K8sObject[]): string[] => {
  const violations: string[] = [];
  const readerRoles = docs.filter(
    (doc) =>
      doc.kind === "ClusterRole" && doc.metadata?.name === "console-reader"
  );
  if (
    readerRoles.length !== 1 ||
    !isDeepStrictEqual(
      normalizeRules(readerRoles[0]?.rules ?? []),
      EXPECTED_READER_RULES
    )
  ) {
    violations.push("missing or invalid console-reader ClusterRole");
  }

  const readerBindings = docs.filter(
    (doc) =>
      doc.kind === "ClusterRoleBinding" &&
      doc.metadata?.name === "console-reader"
  );
  if (
    readerBindings.length !== 1 ||
    readerBindings[0]?.roleRef?.kind !== "ClusterRole" ||
    readerBindings[0]?.roleRef?.name !== "console-reader" ||
    !isDeepStrictEqual(readerBindings[0]?.subjects, CONSOLE_SUBJECT)
  ) {
    violations.push("missing or invalid console-reader ClusterRoleBinding");
  }

  const hasLogsRole = docs.some(
    (doc) =>
      doc.kind === "ClusterRole" &&
      doc.metadata?.name === "console-logs" &&
      isDeepStrictEqual(doc.rules, [
        { apiGroups: [""], resources: ["pods/log"], verbs: ["get"] },
      ])
  );
  if (!hasLogsRole) {
    violations.push("missing or invalid console-logs ClusterRole");
  }

  const consoleBindings = docs
    .filter(
      (doc) =>
        (doc.kind === "RoleBinding" || doc.kind === "ClusterRoleBinding") &&
        (doc.roleRef?.name === "console-logs" ||
          asArray(doc.subjects).some(isConsoleSubject))
    )
    .map((doc) => [
      doc.kind,
      doc.metadata?.namespace ?? null,
      doc.roleRef?.kind ?? null,
      doc.roleRef?.name ?? null,
      doc.subjects ?? [],
    ])
    .toSorted(compareBindings);
  if (
    !isDeepStrictEqual(
      consoleBindings,
      [...EXPECTED_BINDINGS].toSorted(compareBindings)
    )
  ) {
    violations.push("console RBAC bindings do not match expected set");
  }
  return violations;
};

const checkPanelStorage = (docs: readonly K8sObject[]): string[] => {
  const panelPvcs = docs.filter(
    (doc) =>
      doc.kind === "PersistentVolumeClaim" &&
      doc.metadata?.namespace === "agents" &&
      doc.metadata?.name === "panel-stats"
  );
  if (
    panelPvcs.length !== 1 ||
    asObject(asObject(asObject(panelPvcs[0]?.spec).resources).requests)
      .storage !== "1Gi"
  ) {
    return ["missing or invalid agents/panel-stats PVC"];
  }
  return [];
};

const consoleRetirementViolations = (
  docs: readonly K8sObject[]
): readonly string[] => [
  ...checkRetiredWorkloads(docs),
  ...checkConsoleWorkloads(docs),
  ...checkConsoleRbac(docs),
  ...checkPanelStorage(docs),
];

const RETIRED_PANEL_PATTERN = /deploy\/panel\/base/u;

const registrationViolations = (
  targets: Readonly<Partial<Record<string, readonly string[]>>>,
  homeKustomization: string
): readonly string[] => {
  const violations: string[] = [];
  if (!targets["deploy/console/base"]?.includes("Deployment")) {
    violations.push(
      "deployer does not register deploy/console/base Deployment"
    );
  }
  if (!homeKustomization.includes("deploy/panel-storage/base")) {
    violations.push(
      "clusters/home/base/kustomization.yaml does not include deploy/panel-storage/base"
    );
  }
  if (
    Object.hasOwn(targets, "deploy/panel/base") ||
    RETIRED_PANEL_PATTERN.test(homeKustomization)
  ) {
    violations.push("retired Panel workload remains registered");
  }
  return violations;
};

it.live(
  "rendered home manifests and registrations satisfy the Console retirement contract",
  () =>
    Effect.gen(function* verifyConsoleRetirementContract() {
      const fs = yield* FileSystem.FileSystem;
      const docs = yield* renderHome;
      assert.deepEqual(consoleRetirementViolations(docs), []);

      const homeKustomization = yield* fs.readFileString(
        `${REPO_ROOT}/clusters/home/base/kustomization.yaml`
      );
      assert.deepEqual(
        registrationViolations(deployerTargets, homeKustomization),
        []
      );
    }).pipe(Effect.provide(liveLayer))
);

it.live(
  "rejects retired Panel workloads, extra Console bindings, and stale registrations",
  () =>
    Effect.gen(function* verifyConsoleRetirementRejections() {
      const docs = structuredClone(yield* renderHome);

      const withRetiredPanel: readonly K8sObject[] = [
        ...docs,
        {
          kind: "Deployment",
          metadata: { name: "panel", namespace: "agents" },
        },
      ];
      assert.include(
        consoleRetirementViolations(withRetiredPanel),
        "retired Deployment agents/panel still rendered"
      );

      const withExtraBinding: readonly K8sObject[] = [
        ...docs,
        {
          kind: "RoleBinding",
          metadata: { name: "extra-console", namespace: "default" },
          roleRef: { kind: "ClusterRole", name: "admin" },
          subjects: CONSOLE_SUBJECT,
        },
      ];
      assert.include(
        consoleRetirementViolations(withExtraBinding),
        "console RBAC bindings do not match expected set"
      );

      assert.include(
        registrationViolations(
          {
            "deploy/console/base": ["Deployment"],
            "deploy/panel/base": ["Deployment"],
          },
          "deploy/panel-storage/base\n"
        ),
        "retired Panel workload remains registered"
      );
    }).pipe(Effect.provide(liveLayer))
);
