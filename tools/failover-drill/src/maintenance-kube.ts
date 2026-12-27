import { Effect, Schema } from "effect";

import { list, Node } from "./census.ts";
import type { Evidence, Phase } from "./maintenance-schema.ts";

const {
  Array: array,
  Int: int,
  String: string,
  Struct: struct,
  optionalKey: optional,
} = Schema;
const labels = Schema.Record(string, string);
const Pod = struct({
  metadata: struct({
    annotations: optional(labels),
    labels: optional(labels),
    namespace: string,
    ownerReferences: optional(
      array(struct({ controller: optional(Schema.Boolean), kind: string }))
    ),
  }),
  status: optional(
    struct({
      conditions: optional(array(struct({ status: string, type: string }))),
      phase: optional(string),
    })
  ),
});
const Selector = struct({
  matchExpressions: optional(
    array(
      struct({
        key: string,
        operator: Schema.Literals(["In", "NotIn", "Exists", "DoesNotExist"]),
        values: optional(array(string)),
      })
    )
  ),
  matchLabels: optional(labels),
});
const Budget = struct({
  metadata: struct({ generation: int, namespace: string }),
  spec: struct({
    selector: optional(Schema.NullOr(Selector)),
    unhealthyPodEvictionPolicy: optional(
      Schema.Literals(["AlwaysAllow", "IfHealthyBudget"])
    ),
  }),
  status: optional(
    struct({ disruptionsAllowed: int, observedGeneration: int })
  ),
});

const needsEviction = ({ metadata, status }: typeof Pod.Type) =>
  status?.phase !== "Succeeded" &&
  status?.phase !== "Failed" &&
  !Object.hasOwn(metadata.annotations ?? {}, "kubernetes.io/config.mirror") &&
  !metadata.ownerReferences?.some(
    ({ kind, controller }) => kind === "DaemonSet" && controller
  );

const selects = (
  selector: typeof Selector.Type | null | undefined,
  podLabels: Readonly<Record<string, string>>
) => {
  if (!selector) {
    return false;
  }
  return (
    Object.entries(selector.matchLabels ?? {}).every(
      ([key, value]) =>
        Object.hasOwn(podLabels, key) && podLabels[key] === value
    ) &&
    (selector.matchExpressions ?? []).every(({ key, operator, values }) => {
      const has = Object.hasOwn(podLabels, key);
      const value = has ? podLabels[key] : undefined;
      switch (operator) {
        case "In": {
          return value !== undefined && values?.includes(value) === true;
        }
        case "NotIn": {
          return value === undefined || values?.includes(value) === false;
        }
        case "Exists": {
          return has;
        }
        case "DoesNotExist": {
          return !has;
        }
        default: {
          return operator satisfies never;
        }
      }
    })
  );
};

const countsAgainstBudget = (
  pod: typeof Pod.Type,
  spec: (typeof Budget.Type)["spec"]
) =>
  (spec.unhealthyPodEvictionPolicy !== "AlwaysAllow" ||
    pod.status?.conditions?.some(
      ({ status, type }) => type === "Ready" && status === "True"
    )) &&
  selects(spec.selector, pod.metadata.labels ?? {});

const readyStatus = (status: string | undefined) => {
  if (status === "True" || status === "False") {
    return status === "True";
  }
  return "unknown";
};

export const collectKubernetesEvidence = Effect.fnUntraced(
  function* collectKubernetesEvidence(
    kubeconfig: string,
    target: string,
    phase: Phase,
    observedAt: string
  ) {
    const [nodes, pods, budgets] = yield* Effect.all(
      [
        list(kubeconfig, Node, "nodes").pipe(Effect.orElseSucceed(() => null)),
        list(
          kubeconfig,
          Pod,
          "pods",
          "-A",
          "--field-selector",
          `spec.nodeName=${target}`
        ).pipe(Effect.orElseSucceed(() => null)),
        phase === "return-to-service"
          ? Effect.succeed(null)
          : list(
              kubeconfig,
              Budget,
              "poddisruptionbudgets.v1.policy",
              "-A"
            ).pipe(Effect.orElseSucceed(() => null)),
      ],
      { concurrency: "unbounded" }
    );
    const node = nodes?.find(({ metadata }) => metadata.name === target);
    const evictable = pods?.filter(needsEviction);
    const ready = node?.status?.conditions?.find(
      ({ type }) => type === "Ready"
    );
    const otherCordoned = nodes?.filter(
      ({ metadata, spec }) => metadata.name !== target && spec.unschedulable
    ).length;
    return {
      phase,
      schemaVersion: "1",
      target,
      ...(node && {
        node: {
          cordoned: node.spec.unschedulable ?? false,
          drained: evictable === undefined ? "unknown" : evictable.length === 0,
          id: target,
          observedAt,
          ready: readyStatus(ready?.status),
          remainingWorkloadPods: evictable?.length ?? "unknown",
        },
      }),
      ...(budgets &&
        evictable && {
          disruption: {
            budgets: budgets.map(({ metadata, spec, status }) => ({
              disruptionsAllowed:
                status &&
                status.observedGeneration === metadata.generation &&
                status.disruptionsAllowed >= 0
                  ? status.disruptionsAllowed
                  : "unknown",
              matchedPodsOnTarget: evictable.filter(
                (pod) =>
                  metadata.namespace === pod.metadata.namespace &&
                  countsAgainstBudget(pod, spec)
              ).length,
            })),
            observedAt,
          },
        }),
      operations: {
        activeCriticalSessions: "unknown",
        activeWorkerLeases: "unknown",
        observedAt,
        otherMaintenance: otherCordoned || "unknown",
        targetMaintenance: "unknown",
      },
    } satisfies Evidence;
  }
);
