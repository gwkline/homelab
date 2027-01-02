import type { SchedulingPolicy } from "@homelab/domain/scheduling";

import {
  entries,
  fields,
  namespace,
  podSchedulingViolations,
  podTemplate,
} from "./durability.ts";
import type { KubeObject } from "./objects.ts";
import {
  fitsNode,
  hasBatchBounds,
  isNodeHealthTaint,
  matchesRequiredNodeAffinity,
  volumePlacement,
} from "./scheduling-pod.ts";
import type { SchedulingHost } from "./scheduling.ts";

type Policy = SchedulingPolicy["workloads"][string];
type Restrictions = Policy["hardRestrictions"];

const policy = (
  workloadClass: Policy["workloadClass"],
  hardRestrictions: Restrictions,
  preferences: Policy["preferences"] = []
): Policy => ({ hardRestrictions, preferences, workloadClass });

const general = { trustBoundary: "general" } as const;
const spread = policy("stateless-replicated", general, ["spread-by-host"]);
const platform = policy("platform", general, ["spread-by-host"]);
const work = policy("interactive-work", {
  existingOnly: true,
  pinnedException: "work-t3",
  trustBoundary: "work-t3",
});
const nas = policy("node-local-state", {
  existingOnly: true,
  pinnedException: "nas",
  trustBoundary: "nas-local",
});
const gpu = policy("node-local-state", {
  ...general,
  existingOnly: true,
  pinnedException: "gpu",
});
const desktop = policy("desktop-only", {
  outsideCluster: true,
  pinnedException: "desktop-only-docker",
});

export const homelabSchedulingPolicy: SchedulingPolicy = {
  schemaVersion: "1",
  workloads: {
    "agents/Deployment/chat-model": gpu,
    "agents/Deployment/cliproxyapi-personal": platform,
    "agents/Deployment/cliproxyapi-work": platform,
    "agents/Deployment/console": platform,
    "agents/Deployment/console-actions": spread,
    "agents/Deployment/knowledge-embedder": spread,
    "agents/Deployment/knowledge-ingest": spread,
    "agents/Deployment/knowledge-retrieval": spread,
    "backup/CronJob/knowledge-personal-publish": nas,
    "backup/CronJob/nas-backup": nas,
    "backup/CronJob/nas-backup-verify": nas,
    "backup/CronJob/nas-restore-drill": nas,
    "kube-system/Deployment/coredns": platform,
    "photos/CronJob/photos-backup": nas,
    "photos/CronJob/photos-restore-drill": nas,
    "photos/Deployment/immich-cache": nas,
    "photos/Deployment/immich-db": nas,
    "photos/Deployment/immich-machine-learning": gpu,
    "photos/Deployment/immich-server": nas,
    "work/ConfigMap/work-docker-endpoint": desktop,
    "work/Deployment/work-docker-vm": desktop,
    "work/StatefulSet/work-t3code": work,
    "work/StatefulSet/work-t3code-desktop": work,
  },
};

export const discretionaryCompute = policy(
  "discretionary-compute",
  {
    ...general,
    approvedRole: "model-jobs",
    boundedBatch: true,
  },
  ["prefer-new-capacity"]
);

export const trustedIsolatedWorkBuilds = policy(
  "trusted-isolated-work-builds",
  {
    approvedRole: "isolated-work",
    boundedBatch: true,
    trustBoundary: "isolated-synthetic",
  }
);

export const workloadKey = (object: KubeObject) =>
  `${namespace(object)}/${object.kind}/${object.metadata.name}`;

export const approvedFor = (host: SchedulingHost, rules: Restrictions) =>
  !rules.outsideCluster &&
  host.intent.state === "enabled" &&
  host.intent.approvedRoles.some(
    (role) => role === "worker" || role === "control-plane-server"
  ) &&
  (!rules.existingOnly || host.intent.membership === "existing") &&
  (!rules.trustBoundary ||
    host.intent.workloadTrustBoundaries.includes(rules.trustBoundary)) &&
  (!rules.approvedRole ||
    host.intent.approvedRoles.includes(rules.approvedRole)) &&
  (!rules.pinnedException ||
    host.intent.pinnedExceptions.includes(rules.pinnedException));

const preempting = (
  spec: Readonly<Record<string, unknown>>,
  objects: readonly KubeObject[]
) => {
  if (spec["preemptionPolicy"] === "Never") {
    return false;
  }
  const name = spec["priorityClassName"];
  if (
    name === "homelab-platform" ||
    name === "system-node-critical" ||
    name === "system-cluster-critical"
  ) {
    return true;
  }
  if (name === "homelab-batch") {
    return false;
  }
  const priority = objects.find(
    (object) =>
      object.kind === "PriorityClass" &&
      (typeof name === "string"
        ? object.metadata.name === name
        : object["globalDefault"] === true)
  );
  return priority
    ? priority["preemptionPolicy"] !== "Never" && Number(priority["value"]) > 0
    : typeof name === "string" && name !== "";
};

export const schedulingPolicyViolations = (
  objects: readonly KubeObject[],
  hosts: readonly SchedulingHost[],
  catalog = homelabSchedulingPolicy
): readonly string[] => {
  const violations = podSchedulingViolations(objects);
  for (const object of objects) {
    const template = podTemplate(object);
    if (template === null) {
      continue;
    }
    const key = workloadKey(object);
    const spec = fields(template["spec"]);
    const mapping = catalog.workloads[key];
    if (!mapping) {
      violations.push(`${key}: missing workload class`);
      continue;
    }
    const rules = mapping.hardRestrictions;
    if (rules.outsideCluster) {
      violations.push(
        `${key}: desktop-only service must stay outside Kubernetes`
      );
    }
    if (
      entries(spec["tolerations"]).some((item) => {
        const tolerance = fields(item);
        const seconds = tolerance["tolerationSeconds"];
        const boundedNodeHealth =
          isNodeHealthTaint(tolerance["key"]) &&
          tolerance["effect"] === "NoExecute" &&
          typeof seconds === "number" &&
          Number.isSafeInteger(seconds) &&
          seconds > 0;
        return (
          !tolerance["key"] ||
          !tolerance["effect"] ||
          (tolerance["operator"] === "Exists" && !boundedNodeHealth)
        );
      })
    ) {
      violations.push(`${key}: broad toleration`);
    }
    if (mapping.workloadClass !== "platform" && preempting(spec, objects)) {
      violations.push(`${key}: preemption may displace active work`);
    }
    if (rules.boundedBatch && !hasBatchBounds(object, spec)) {
      violations.push(
        `${key}: batch needs CPU/memory requests and limits, and bounded concurrency`
      );
    }
    const { volumes } = volumePlacement(
      object,
      spec,
      objects,
      rules.pinnedException
    );
    for (const host of hosts) {
      if (
        !rules.outsideCluster &&
        !approvedFor(host, rules) &&
        fitsNode(spec, host) !== false &&
        volumes.every(
          ({ affinity }) =>
            matchesRequiredNodeAffinity(affinity, host) !== false
        )
      ) {
        violations.push(
          `${key}: placement does not exclude unapproved host ${host.intent.id}`
        );
      }
    }
  }
  return violations;
};

const profileTargets = new Set([
  "agents/Deployment/console",
  "agents/Deployment/console-actions",
  "agents/Deployment/knowledge-embedder",
  "agents/Deployment/knowledge-ingest",
  "agents/Deployment/knowledge-retrieval",
  "kube-system/Deployment/coredns",
]);

export const buildOptInSchedulingProfile = (
  objects: readonly KubeObject[]
): readonly KubeObject[] =>
  objects
    .filter((object) => profileTargets.has(workloadKey(object)))
    .map((object) => {
      const spec = fields(object["spec"]);
      const selector = fields(spec["selector"]);
      if (
        !Object.keys(fields(selector["matchLabels"])).length &&
        !entries(selector["matchExpressions"]).length
      ) {
        throw new Error(`${workloadKey(object)}: missing deployment selector`);
      }
      const template = fields(spec["template"]);
      const pod = fields(template["spec"]);
      const affinity = fields(pod["affinity"]);
      const anti = fields(affinity["podAntiAffinity"]);
      const topologyKey = "kubernetes.io/hostname";
      const preferred = entries(
        anti["preferredDuringSchedulingIgnoredDuringExecution"]
      );
      const spreadConstraints = entries(pod["topologySpreadConstraints"]);
      return {
        ...object,
        spec: {
          ...spec,
          template: {
            ...template,
            spec: {
              ...pod,
              affinity: {
                ...affinity,
                podAntiAffinity: {
                  ...anti,
                  preferredDuringSchedulingIgnoredDuringExecution:
                    preferred.some(
                      (term) =>
                        fields(fields(term)["podAffinityTerm"])[
                          "topologyKey"
                        ] === topologyKey
                    )
                      ? preferred
                      : [
                          ...preferred,
                          {
                            podAffinityTerm: {
                              labelSelector: selector,
                              topologyKey,
                            },
                            weight: 100,
                          },
                        ],
                },
              },
              topologySpreadConstraints: spreadConstraints.some(
                (term) =>
                  fields(term)["topologyKey"] === topologyKey &&
                  fields(term)["whenUnsatisfiable"] === "ScheduleAnyway"
              )
                ? spreadConstraints
                : [
                    ...spreadConstraints,
                    {
                      labelSelector: selector,
                      maxSkew: 1,
                      topologyKey,
                      whenUnsatisfiable: "ScheduleAnyway",
                    },
                  ],
            },
          },
        },
      };
    });
