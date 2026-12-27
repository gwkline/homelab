import type {
  CapacityReport,
  SchedulingPolicy,
} from "@homelab/domain/scheduling";

import { entries, fields, namespace, podTemplate } from "./durability.ts";
import type { KubeObject } from "./objects.ts";
import {
  add,
  all,
  effectivePodRequests,
  fitsNode,
  isNodeHealthTaint,
  matchesRequiredNodeAffinity,
} from "./scheduling-pod.ts";
import type { Resources } from "./scheduling-pod.ts";
import {
  approvedFor,
  homelabSchedulingPolicy,
  workloadKey,
} from "./scheduling-policy.ts";

export {
  buildOptInSchedulingProfile,
  discretionaryCompute,
  homelabSchedulingPolicy,
  schedulingPolicyViolations,
  trustedIsolatedWorkBuilds,
} from "./scheduling-policy.ts";
export { effectivePodRequests } from "./scheduling-pod.ts";

type Unknown = null | "unknown";
type Scenario = CapacityReport["current"];
type Placement = Scenario["placement"];
type Readiness = Scenario["workloads"][string]["backendReadiness"];
type Rules = SchedulingPolicy["workloads"][string]["hardRestrictions"];
type Headroom = Readonly<Record<string, number | null>>;
type Pod = Readonly<Record<string, unknown>>;
type Match = boolean | null;
interface Taint {
  readonly key: string;
  readonly value?: string;
  readonly effect: "NoSchedule" | "NoExecute" | "PreferNoSchedule";
}

export interface SchedulingHost {
  readonly intent: {
    readonly id: string;
    readonly state: "enabled" | "pending" | "disabled";
    readonly membership: "existing" | "candidate";
    readonly availability: "always-on" | "intermittent" | "unknown";
    readonly approvedRoles: readonly string[];
    readonly workloadTrustBoundaries: readonly string[];
    readonly pinnedExceptions: readonly string[];
  };
  readonly observed: {
    readonly id: string;
    readonly reachable: boolean | "unknown";
    readonly allocatable: {
      readonly cpuCores: number | Unknown;
      readonly memoryBytes: number | Unknown;
    };
    readonly gpu: {
      readonly allocatableDevices: number | "unknown";
      readonly installed: boolean | "unknown";
      readonly pluginReady: boolean | "unknown";
    };
    readonly filesystems?: readonly {
      readonly filesystemId: string;
      readonly localVolumeTies: readonly string[];
      readonly mountStatus: "mounted" | "missing" | "wrong-mount" | "unknown";
    }[];
  } | null;
  readonly nodeName: string;
  readonly labels: Readonly<Record<string, string>>;
  readonly taints: readonly Taint[];
  readonly ready: boolean | "unknown";
  readonly unschedulable: boolean | "unknown";
  readonly additionalAllocatable: Headroom;
  readonly reservations: {
    readonly systemOutsideAllocatable: Resources;
    readonly interactiveSpare: Resources;
    readonly otherPodRequests: Resources;
  } | null;
}

interface WorkloadEvidence {
  readonly readyReplicas?: readonly { readonly hostId: string }[];
  readonly backendReadiness?: Readiness;
  readonly ingressReadiness?: Readiness;
}

export interface CapacityInput {
  readonly hosts: readonly SchedulingHost[];
  readonly objects: readonly KubeObject[];
  readonly policy?: SchedulingPolicy;
  readonly evidence?: Readonly<Record<string, WorkloadEvidence>>;
  readonly searchLimit?: number;
}

interface Model {
  readonly key: string;
  readonly pod: Pod;
  readonly desired: number;
  readonly requests: Resources | null;
  readonly rules: Rules | undefined;
  readonly prefersNew: boolean;
  readonly volumes: readonly {
    readonly affinity: Pod;
    readonly name: string;
  }[];
  readonly missingVolumeEvidence: boolean;
  readonly pinned: boolean;
}

const byText = (a: string, b: string) => {
  if (a < b) {
    return -1;
  }
  return Number(a > b);
};
const count = (value: unknown): number | null =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : null;

const activeReplicas = (object: KubeObject): number | null => {
  const spec = fields(object["spec"]);
  switch (object.kind) {
    case "Deployment":
    case "ReplicaSet":
    case "StatefulSet": {
      return count(spec["replicas"] ?? 1);
    }
    case "Job": {
      if (spec["suspend"] === true) {
        return 0;
      }
      const parallelism = count(spec["parallelism"] ?? 1);
      const completions = count(spec["completions"] ?? parallelism);
      return parallelism === null || completions === null
        ? null
        : Math.min(parallelism, completions);
    }
    // CronJobs do not create continuous demand. Supply active/representative Jobs explicitly.
    case "CronJob": {
      return 0;
    }
    default: {
      return 1;
    }
  }
};

const modelWorkloads = (
  objects: readonly KubeObject[],
  policy: SchedulingPolicy
) =>
  objects
    .toSorted((a, b) => byText(workloadKey(a), workloadKey(b)))
    .flatMap((object): readonly Model[] => {
      const template = podTemplate(object);
      if (template === null) {
        return [];
      }
      const key = workloadKey(object);
      const pod = fields(template["spec"]);
      const spec = fields(object["spec"]);
      const mapping = policy.workloads[key];
      const desired = activeReplicas(object);
      let missingVolumeEvidence =
        entries(spec["volumeClaimTemplates"]).length > 0;
      let pinned = mapping?.hardRestrictions.pinnedException !== undefined;
      const volumes = entries(pod["volumes"]).flatMap((item) => {
        const volume = fields(item);
        if (volume["hostPath"] !== undefined) {
          pinned = true;
          if (!mapping?.hardRestrictions.pinnedException) {
            missingVolumeEvidence = true;
          }
        }
        if (volume["ephemeral"] !== undefined) {
          missingVolumeEvidence = true;
        }
        const name = fields(volume["persistentVolumeClaim"])["claimName"];
        if (typeof name !== "string") {
          return [];
        }
        const claim = objects.find(
          (obj) =>
            obj.kind === "PersistentVolumeClaim" &&
            namespace(obj) === namespace(object) &&
            obj.metadata.name === name
        );
        const binding = fields(claim?.["spec"])["volumeName"];
        const pv =
          typeof binding === "string" &&
          objects.find(
            (obj) =>
              obj.kind === "PersistentVolume" && obj.metadata.name === binding
          );
        if (!pv) {
          missingVolumeEvidence = true;
          return [];
        }
        const pvSpec = fields(pv["spec"]);
        const { required } = fields(pvSpec["nodeAffinity"]);
        const local =
          pvSpec["local"] !== undefined ||
          pvSpec["hostPath"] !== undefined ||
          pvSpec["storageClassName"] === "local-path";
        pinned ||= local || required !== undefined;
        if (
          (local && required === undefined) ||
          entries(pvSpec["accessModes"]).includes("ReadWriteOncePod") ||
          (!local && entries(pvSpec["accessModes"]).includes("ReadWriteOnce"))
        ) {
          missingVolumeEvidence = true;
        }
        return required === undefined || typeof binding !== "string"
          ? []
          : [{ affinity: fields(required), name: binding }];
      });
      return [
        {
          desired: desired ?? 1,
          key,
          missingVolumeEvidence,
          pinned,
          pod,
          prefersNew:
            mapping?.preferences.includes("prefer-new-capacity") ?? false,
          requests: desired === null ? null : effectivePodRequests(pod),
          rules: mapping?.hardRestrictions,
          volumes,
        },
      ];
    });

const isDown = (host: SchedulingHost) =>
  host.ready === false || host.observed?.reachable === false;

const hostAvailability = (
  host: SchedulingHost,
  excluded: string | null,
  recovering: boolean
): Match => {
  if (
    host.intent.id === excluded ||
    host.intent.state !== "enabled" ||
    host.unschedulable === true
  ) {
    return false;
  }
  if (
    host.observed?.id !== host.intent.id ||
    host.unschedulable === "unknown"
  ) {
    return null;
  }
  if (!recovering && isDown(host)) {
    return false;
  }
  return (host.ready === true && host.observed.reachable === true) ||
    (recovering && isDown(host))
    ? true
    : null;
};

const podPlacement = (model: Model, host: SchedulingHost): Match =>
  all([
    fitsNode(model.pod, host),
    model.missingVolumeEvidence ? null : true,
    ...model.volumes.map(({ affinity, name }) => {
      const ties = host.observed?.filesystems?.filter((fs) =>
        fs.localVolumeTies.includes(name)
      );
      return all([
        matchesRequiredNodeAffinity(affinity, host),
        ties?.length && !ties.some((fs) => fs.mountStatus === "mounted")
          ? null
          : true,
      ]);
    }),
  ]);

const restrict = (model: Model, host: SchedulingHost): Match =>
  all([
    model.rules ? approvedFor(host, model.rules) : null,
    podPlacement(model, host),
  ]);

const gpuCount = (
  gpu: NonNullable<SchedulingHost["observed"]>["gpu"] | undefined
) => {
  if (gpu?.installed === false || gpu?.pluginReady === false) {
    return 0;
  }
  return gpu?.installed === true && gpu.pluginReady === true
    ? count(gpu.allocatableDevices)
    : null;
};

const remaining = (
  host: SchedulingHost,
  daemons: readonly Model[]
): Headroom => {
  const { observed } = host;
  const cores = observed?.allocatable.cpuCores;
  const gpu = observed?.gpu;
  const capacity: Headroom = {
    ...host.additionalAllocatable,
    cpu: typeof cores === "number" ? count(Math.floor(cores * 1000)) : null,
    memory: count(observed?.allocatable.memoryBytes),
    "nvidia.com/gpu": gpuCount(gpu),
  };
  if (!host.reservations) {
    return Object.fromEntries(Object.keys(capacity).map((key) => [key, null]));
  }
  const { systemOutsideAllocatable, interactiveSpare, otherPodRequests } =
    host.reservations;
  let reserved = add(
    add(systemOutsideAllocatable, interactiveSpare),
    otherPodRequests
  );
  for (const daemon of daemons) {
    const match = podPlacement(daemon, host);
    if (match === false) {
      continue;
    }
    if (match === null || !daemon.requests) {
      return Object.fromEntries(
        Object.keys(capacity).map((key) => [key, null])
      );
    }
    reserved = add(reserved, daemon.requests);
  }
  return Object.fromEntries(
    [...new Set([...Object.keys(capacity), ...Object.keys(reserved)])].map(
      (key) => {
        const total = count(capacity[key]);
        const used = count(reserved[key] ?? 0);
        return [key, total === null || used === null ? null : total - used];
      }
    )
  );
};

const overcommitted = (headroom: Headroom) =>
  Object.values(headroom).some((value) => value !== null && value < 0);

const resourceFit = (headroom: Headroom, request: Resources): Match => {
  if (overcommitted(headroom)) {
    return false;
  }
  return all(
    Object.entries(request).map(([key, amount]) => {
      const free = Object.hasOwn(headroom, key) ? headroom[key] : null;
      if (amount === 0) {
        return true;
      }
      return free === null || free === undefined ? null : free >= amount;
    })
  );
};

interface Replica {
  readonly model: Model;
  readonly index: number;
  readonly candidates: readonly string[];
}

const noFit: Placement = { kind: "indeterminate", reason: "no-fit" };
const missing: Placement = {
  kind: "indeterminate",
  reason: "missing-evidence",
};
const bound: Placement = { kind: "indeterminate", reason: "search-bound" };
const compareReplicas = (a: Replica, b: Replica) =>
  a.candidates.length - b.candidates.length ||
  byText(a.model.key, b.model.key) ||
  a.index - b.index;

const search = (
  replicas: readonly Replica[],
  headroom: Map<string, Headroom>,
  stepLimit: number
): Placement => {
  const chosen = new Map<Replica, string>();
  const steps = replicas.map(() => 0);
  const previous = new Map<Replica, Headroom>();
  let index = 0;
  let budget = stepLimit;
  while (index >= 0 && index < replicas.length) {
    if (budget <= 0) {
      return bound;
    }
    budget -= 1;
    const replica = replicas[index];
    if (!replica) {
      return bound;
    }
    const offset = steps[index] ?? 0;
    const candidates = replica.candidates.toSorted((a, b) => {
      const countOn = (id: string) =>
        [...chosen].filter(
          ([other, host]) =>
            other.model.key === replica.model.key && host === id
        ).length;
      return countOn(a) - countOn(b);
    });
    const id = candidates[offset];
    if (id === undefined) {
      steps[index] = 0;
      index -= 1;
      const prior = replicas[index];
      const host = prior && chosen.get(prior);
      const saved = prior && previous.get(prior);
      if (prior && host && saved) {
        headroom.set(host, saved);
        chosen.delete(prior);
      }
      continue;
    }
    steps[index] = offset + 1;
    const free = headroom.get(id);
    const demand = replica.model.requests ?? {};
    if (!free || resourceFit(free, demand) !== true) {
      continue;
    }
    chosen.set(replica, id);
    previous.set(replica, free);
    headroom.set(
      id,
      Object.fromEntries(
        Object.entries(free).map(([key, total]) => [
          key,
          total === null ? null : total - (demand[key] ?? 0),
        ])
      )
    );
    index += 1;
  }
  return index < 0
    ? noFit
    : {
        kind: "witness",
        remainingByHost: Object.fromEntries(
          [...headroom].filter(([, free]) => !overcommitted(free))
        ),
        replicas: [...chosen]
          .map(([replica, hostId]) => ({
            hostId,
            replicaIndex: replica.index,
            workload: replica.model.key,
          }))
          .toSorted(
            (a, b) =>
              byText(a.workload, b.workload) || a.replicaIndex - b.replicaIndex
          ),
      };
};

const plan = (
  models: readonly Model[],
  daemons: readonly Model[],
  observedHosts: readonly SchedulingHost[],
  excluded: string | null,
  recovering: boolean,
  limit: number
) => {
  const hosts = recovering
    ? observedHosts.map((host) =>
        isDown(host)
          ? {
              ...host,
              taints: host.taints.filter(({ key }) => !isNodeHealthTaint(key)),
            }
          : host
      )
    : observedHosts;
  const headroom = new Map(
    hosts
      .filter((host) => hostAvailability(host, excluded, recovering) === true)
      .map((host) => [host.intent.id, remaining(host, daemons)])
  );
  const replicas: Replica[] = [];
  const blocked = new Map<
    string,
    "pinned-outage" | "insufficient" | "unknown"
  >();
  for (const model of models) {
    if (model.desired === 0 || model.rules?.outsideCluster) {
      continue;
    }
    const destinations = hosts.map((host) => {
      const correct = restrict(model, host);
      const eligible = all([
        correct,
        hostAvailability(host, excluded, recovering),
      ]);
      const available = headroom.get(host.intent.id);
      const fit = all([
        eligible,
        model.requests && available
          ? resourceFit(available, model.requests)
          : null,
      ]);
      return { eligible, fit, host };
    });
    const candidates = destinations
      .filter(({ fit }) => fit === true)
      .toSorted(
        (a, b) =>
          (model.prefersNew
            ? Number(b.host.intent.membership === "candidate") -
              Number(a.host.intent.membership === "candidate")
            : 0) || byText(a.host.intent.id, b.host.intent.id)
      )
      .map(({ host }) => host.intent.id);
    if (candidates.length === 0) {
      const pinnedOutage =
        model.pinned &&
        destinations.every(({ eligible }) => eligible === false);
      const impossible = pinnedOutage ? "pinned-outage" : "insufficient";
      blocked.set(
        model.key,
        destinations.some(({ fit }) => fit === null) ? "unknown" : impossible
      );
    } else if (replicas.length + model.desired > limit) {
      return { blocked, placement: bound };
    } else {
      for (let index = 0; index < model.desired; index += 1) {
        replicas.push({ candidates, index, model });
      }
    }
  }
  if ([...blocked.values()].some((reason) => reason !== "unknown")) {
    return { blocked, placement: noFit };
  }
  if (blocked.size > 0) {
    return { blocked, placement: missing };
  }
  const placement = search(replicas.toSorted(compareReplicas), headroom, limit);
  if (
    placement.kind === "indeterminate" &&
    placement.reason === "no-fit" &&
    models.some(
      (model) =>
        model.desired > 0 &&
        !model.rules?.outsideCluster &&
        hosts.some((host) => {
          const free = headroom.get(host.intent.id);
          return (
            all([
              restrict(model, host),
              hostAvailability(host, excluded, recovering),
              model.requests && free ? resourceFit(free, model.requests) : null,
            ]) === null
          );
        })
    )
  ) {
    return { blocked, placement: missing };
  }
  return { blocked, placement };
};

const observedByHost = (
  evidence: WorkloadEvidence | undefined,
  hosts: readonly SchedulingHost[],
  excluded: string | null
): Record<string, number> | null => {
  if (!evidence?.readyReplicas) {
    return null;
  }
  const ids = evidence.readyReplicas.map(({ hostId }) => hostId);
  if (ids.some((id) => !hosts.some((host) => host.intent.id === id))) {
    return null;
  }
  const surviving = ids.filter(
    (id) =>
      id !== excluded &&
      hosts.some(
        (host) =>
          host.intent.id === id &&
          host.ready === true &&
          host.observed?.reachable === true
      )
  );
  if (
    ids.some(
      (id) =>
        id !== excluded &&
        hosts.some(
          (host) =>
            host.intent.id === id &&
            (host.ready === "unknown" ||
              host.observed?.reachable === "unknown" ||
              !host.observed)
        )
    )
  ) {
    return null;
  }
  return Object.fromEntries(
    [...new Set(surviving)]
      .toSorted(byText)
      .map((id) => [id, surviving.filter((host) => host === id).length])
  );
};

const placementFit = (placement: Placement): Scenario["schedulability"] => {
  if (placement.kind === "witness") {
    return "fits";
  }
  return placement.reason === "no-fit" ? "does-not-fit" : "unknown";
};

const workloadFit = (
  model: Model,
  valid: boolean,
  witness: boolean,
  blocked: string | undefined,
  isolatedNoFit: boolean
): Scenario["schedulability"] => {
  if (model.rules?.outsideCluster) {
    return "unknown";
  }
  if (witness || (valid && model.desired === 0)) {
    return "fits";
  }
  return blocked === "pinned-outage" ||
    blocked === "insufficient" ||
    isolatedNoFit
    ? "does-not-fit"
    : "unknown";
};

const workloadOutcome = (
  model: Model,
  counts: readonly number[] | null,
  coLocated: boolean | null,
  blocked: string | undefined,
  fit: Scenario["schedulability"],
  recovery: Placement | undefined
): Scenario["workloads"][string]["outcome"] => {
  if (model.rules?.outsideCluster || model.desired === 0) {
    return "unknown";
  }
  if (counts && counts.reduce((a, b) => a + b, 0) >= model.desired) {
    return counts.length > 1 && !coLocated
      ? "host-redundant"
      : "currently-ready";
  }
  if (blocked === "pinned-outage") {
    return blocked;
  }
  if (fit === "fits" || recovery?.kind === "witness") {
    return "schedulable-after-recovery";
  }
  return fit === "does-not-fit" ? "insufficient" : "unknown";
};

const scenario = (
  input: CapacityInput,
  hosts: readonly SchedulingHost[],
  models: readonly Model[],
  daemons: readonly Model[],
  excluded: string | null,
  limit: number,
  valid: boolean
): Scenario => {
  const { placement, blocked } = valid
    ? plan(models, daemons, hosts, excluded, false, limit)
    : { blocked: new Map<string, never>(), placement: missing };
  const recovery =
    valid &&
    placement.kind === "indeterminate" &&
    hosts.some((host) => host.intent.id !== excluded && isDown(host))
      ? plan(models, daemons, hosts, excluded, true, limit).placement
      : undefined;
  const fit = placementFit(placement);
  const isolatedNoFit =
    fit === "does-not-fit" &&
    models.filter((model) => model.desired > 0 && !model.rules?.outsideCluster)
      .length === 1;
  return {
    excludedHostId: excluded,
    placement,
    ...(recovery?.kind === "witness" ? { recoveryPlacement: recovery } : {}),
    schedulability: fit,
    workloads: Object.fromEntries(
      models.map((model): [string, Scenario["workloads"][string]] => {
        const evidence = input.evidence?.[model.key];
        const observed = valid
          ? observedByHost(evidence, hosts, excluded)
          : null;
        const counts = observed ? Object.values(observed) : null;
        const coLocated = counts ? counts.some((value) => value > 1) : null;
        const witnessHosts =
          placement.kind === "witness"
            ? placement.replicas
                .filter((replica) => replica.workload === model.key)
                .map((replica) => replica.hostId)
            : null;
        const reason = blocked.get(model.key);
        const schedulability = workloadFit(
          model,
          valid,
          witnessHosts !== null,
          reason,
          isolatedNoFit
        );
        const outcome = workloadOutcome(
          model,
          counts,
          coLocated,
          reason,
          schedulability,
          recovery
        );
        return [
          model.key,
          {
            backendReadiness:
              excluded === null
                ? (evidence?.backendReadiness ?? "unknown")
                : "unknown",
            desiredReplicas: model.desired,
            ingressReadiness:
              excluded === null
                ? (evidence?.ingressReadiness ?? "unknown")
                : "unknown",
            observedCoLocated: coLocated,
            observedReadyByHost: observed,
            outcome,
            schedulability,
            witnessCoLocated: witnessHosts
              ? new Set(witnessHosts).size < witnessHosts.length
              : null,
          },
        ];
      })
    ),
  };
};

export const analyzeClusterCapacity = (
  input: CapacityInput
): CapacityReport => {
  const hosts = input.hosts.toSorted((a, b) =>
    byText(a.intent.id, b.intent.id)
  );
  const policy = input.policy ?? homelabSchedulingPolicy;
  const models = modelWorkloads(
    input.objects.filter((object) => object.kind !== "DaemonSet"),
    policy
  );
  const daemons = modelWorkloads(
    input.objects.filter((object) => object.kind === "DaemonSet"),
    policy
  );
  const ids = [...new Set(hosts.map((host) => host.intent.id))];
  const keys = [...models, ...daemons].map((model) => model.key);
  const valid =
    ids.length === hosts.length &&
    new Set(hosts.map((host) => host.nodeName)).size === hosts.length &&
    new Set(keys).size === keys.length;
  const limit = Math.min(count(input.searchLimit) ?? 20_000, 20_000);
  return {
    current: scenario(input, hosts, models, daemons, null, limit, valid),
    disruptionBudgets: input.objects
      .filter((obj) => obj.kind === "PodDisruptionBudget")
      .toSorted((a, b) => byText(workloadKey(a), workloadKey(b)))
      .map((obj) => {
        const spec = fields(obj["spec"]);
        const min = spec["minAvailable"];
        const max = spec["maxUnavailable"];
        return {
          name: obj.metadata.name,
          namespace: namespace(obj),
          policy: "voluntary-disruption-only",
          ...(typeof min === "string" || count(min) !== null
            ? {
                minAvailable: typeof min === "string" ? min : (count(min) ?? 0),
              }
            : {}),
          ...(typeof max === "string" || count(max) !== null
            ? {
                maxUnavailable:
                  typeof max === "string" ? max : (count(max) ?? 0),
              }
            : {}),
        };
      }),
    hostLoss: ids.map((id) =>
      scenario(input, hosts, models, daemons, id, limit, valid)
    ),
    schedulerParity: false,
    schemaVersion: "1",
  };
};
