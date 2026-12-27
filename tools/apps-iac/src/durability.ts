import type { KubeObject } from "./objects.ts";

const knownLocalClaims = new Set([
  "agents/chat-model-weights",
  "agents/console-model-feedback",
  "database/pg-backup",
  "work/data-work-t3code-desktop",
  "work/t3state-work-t3code-desktop",
]);
const knownDeploymentPins = new Set([
  "agents/chat-model:chat-model-weights",
  "agents/console:console-model-feedback",
]);
// Budgets that intentionally select pods this repo never renders: the
// k3s-managed CoreDNS deployment. The CNPG operator's pooler deployments
// are covered by the Pooler synthesis below instead.
const knownExternalBudgets = new Set(["kube-system/coredns"]);

export const fields = (value: unknown): Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : {};
export const entries = (value: unknown): readonly unknown[] =>
  Array.isArray(value) ? value : [];
export const namespace = (object: KubeObject) =>
  object.metadata.namespace ?? "default";
const name = (object: KubeObject) =>
  `${namespace(object)}/${object.metadata.name}`;
const ref = (object: KubeObject) => `${object.kind} ${name(object)}`;

export const podTemplate = (object: KubeObject) => {
  const spec = fields(object["spec"]);
  switch (object.kind) {
    case "Pod": {
      return object;
    }
    case "CronJob": {
      return fields(fields(fields(spec["jobTemplate"])["spec"])["template"]);
    }
    case "Deployment":
    case "DaemonSet":
    case "ReplicaSet":
    case "StatefulSet":
    case "Job": {
      return fields(spec["template"]);
    }
    default: {
      return null;
    }
  }
};

export const localStorageViolations = (objects: readonly KubeObject[]) => {
  const violations: string[] = [];
  const pinnedClaims = new Set<string>();
  for (const object of objects) {
    const spec = fields(object["spec"]);
    if (
      object.kind !== "PersistentVolumeClaim" ||
      spec["storageClassName"] !== "local-path"
    ) {
      continue;
    }
    if (!knownLocalClaims.has(name(object))) {
      violations.push(`${ref(object)} is not an allowed local-path claim`);
    }
    const modes = entries(spec["accessModes"]);
    if (modes.includes("ReadWriteOnce") || modes.includes("ReadWriteOncePod")) {
      pinnedClaims.add(name(object));
    }
  }
  for (const object of objects) {
    if (object.kind !== "Deployment") {
      continue;
    }
    const pod = fields(podTemplate(object)?.["spec"]);
    for (const volume of entries(pod["volumes"])) {
      const claim = fields(fields(volume)["persistentVolumeClaim"])[
        "claimName"
      ];
      if (
        typeof claim === "string" &&
        pinnedClaims.has(`${namespace(object)}/${claim}`) &&
        !knownDeploymentPins.has(`${name(object)}:${claim}`)
      ) {
        violations.push(`${ref(object)} uses local-path RWO claim ${claim}`);
      }
    }
  }
  return violations;
};

export const podSchedulingViolations = (objects: readonly KubeObject[]) => {
  const violations: string[] = [];
  for (const object of objects) {
    const spec = fields(podTemplate(object)?.["spec"]);
    for (const spread of entries(spec["topologySpreadConstraints"])) {
      if (fields(spread)["whenUnsatisfiable"] !== "ScheduleAnyway") {
        violations.push(
          `${ref(object)} topology spread must use ScheduleAnyway`
        );
      }
    }
    const antiAffinity = fields(fields(spec["affinity"])["podAntiAffinity"]);
    if (
      entries(antiAffinity["requiredDuringSchedulingIgnoredDuringExecution"])
        .length > 0
    ) {
      violations.push(
        `${ref(object)} pod anti-affinity must be preferred, not required`
      );
    }
    for (const entry of entries(spec["tolerations"])) {
      const toleration = fields(entry);
      if (
        toleration["effect"] === "NoExecute" &&
        toleration["tolerationSeconds"] === 0
      ) {
        violations.push(
          `${ref(object)} has a NoExecute toleration with tolerationSeconds: 0`
        );
      }
    }
    const grace = spec["terminationGracePeriodSeconds"];
    if (typeof grace === "number" && grace < 0) {
      violations.push(
        `${ref(object)} has negative terminationGracePeriodSeconds`
      );
    }
  }
  return violations;
};

const matchesExpression = (
  labels: Readonly<Record<string, unknown>>,
  expression: unknown
) => {
  const { key, operator, values } = fields(expression);
  if (typeof key !== "string") {
    return false;
  }
  const exists = Object.hasOwn(labels, key);
  switch (operator) {
    case "Exists": {
      return exists;
    }
    case "DoesNotExist": {
      return !exists;
    }
    case "In": {
      return exists && entries(values).includes(labels[key]);
    }
    case "NotIn": {
      return !(exists && entries(values).includes(labels[key]));
    }
    default: {
      return false;
    }
  }
};

const matchesSelector = (
  labels: Readonly<Record<string, unknown>>,
  rawSelector: unknown
) => {
  if (rawSelector === undefined || rawSelector === null) {
    return false;
  }
  const selector = fields(rawSelector);
  return (
    Object.entries(fields(selector["matchLabels"])).every(
      ([key, value]) => Object.hasOwn(labels, key) && labels[key] === value
    ) &&
    entries(selector["matchExpressions"]).every((expression) =>
      matchesExpression(labels, expression)
    )
  );
};

export const disruptionBudgetViolations = (objects: readonly KubeObject[]) => {
  const violations: string[] = [];
  const workloads = objects.flatMap((object) => {
    const template = podTemplate(object);
    const spec = fields(object["spec"]);
    if (
      object.apiVersion === "postgresql.cnpg.io/v1" &&
      object.kind === "Pooler"
    ) {
      return [
        {
          labels: { "cnpg.io/poolerName": object.metadata.name },
          object,
          replicas:
            typeof spec["instances"] === "number" ? spec["instances"] : 1,
        },
      ];
    }
    return template
      ? [
          {
            labels: fields(fields(template["metadata"])["labels"]),
            object,
            replicas:
              typeof spec["replicas"] === "number" ? spec["replicas"] : 1,
          },
        ]
      : [];
  });
  for (const budget of objects.filter(
    ({ kind }) => kind === "PodDisruptionBudget"
  )) {
    if (knownExternalBudgets.has(name(budget))) {
      continue;
    }
    const spec = fields(budget["spec"]);
    const matches = workloads.filter(
      ({ labels, object }) =>
        namespace(object) === namespace(budget) &&
        matchesSelector(labels, spec["selector"])
    );
    if (matches.length === 0) {
      violations.push(`${ref(budget)} selector matches no pod templates`);
      continue;
    }
    const replicas = matches.reduce(
      (count, workload) => count + workload.replicas,
      0
    );
    const { minAvailable, maxUnavailable } = spec;
    if (typeof minAvailable === "number" && minAvailable >= replicas) {
      violations.push(
        `${ref(budget)} minAvailable ${minAvailable} leaves no disruptions for ${replicas} replicas`
      );
    }
    if (typeof maxUnavailable === "number" && maxUnavailable < 1) {
      violations.push(`${ref(budget)} maxUnavailable must be at least 1`);
    }
  }
  return violations;
};
