import type { MachineFleetHost } from "@homelab/domain/machine-fleet";
import { Array as Arr } from "effect";

import type { FleetObservations } from "./fleet-observations.ts";
import { assessService } from "./fleet-service-placement.ts";
import { observeStorage, scoped } from "./fleet-storage-placement.ts";

type Pod = FleetObservations["pods"][number];
type Impact = MachineFleetHost["offlineImpact"];
export type ImpactItem = Impact["unknowns"][number];
interface Requests {
  readonly cpu: number;
  readonly memory: number;
}
export interface PlacementNode {
  readonly cpu: number;
  readonly id: string;
  readonly memory: number;
  readonly ready: boolean;
  readonly requests: Requests;
  readonly schedulable: boolean;
}

export const livePod = (pod: Pod) =>
  pod.status?.phase !== "Succeeded" && pod.status?.phase !== "Failed";

export const publicId = (name: string) =>
  /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u.test(name) &&
  name.length <= 63 &&
  !/^[\da-f]{2}(?:-[\da-f]{2}){5}$/iu.test(name);

const publicName = (namespace: string, name: string, fallback: string) =>
  publicId(namespace) && publicId(name) ? `${name} (${namespace})` : fallback;

const controllingOwner = (meta: Pod["metadata"]) =>
  meta.ownerReferences?.find(({ controller }) => controller);

const observeWorkloads = (
  observations: FleetObservations,
  storageFor: ReturnType<typeof observeStorage>["storageFor"]
) => {
  const controllers = new Map(
    [
      ...observations.deployments,
      ...observations.replicaSets,
      ...observations.statefulSets,
    ].flatMap((controller) =>
      controller.metadata.uid === undefined
        ? []
        : [[controller.metadata.uid, controller] as const]
    )
  );
  const pods = observations.pods.filter(livePod).map((pod) => {
    const owner = controllingOwner(pod.metadata);
    const replicaSet =
      owner?.kind === "ReplicaSet" ? controllers.get(owner.uid) : undefined;
    const workload =
      (replicaSet && controllingOwner(replicaSet.metadata)) ?? owner;
    return {
      key: workload?.uid ?? scoped(pod.metadata),
      name: publicName(
        pod.metadata.namespace,
        workload?.name ?? pod.metadata.name,
        "An unnamed workload"
      ),
      pod,
      storage: storageFor(pod),
      workload,
    };
  });
  const podsByUid = new Map(
    pods.map((entry) => [entry.pod.metadata.uid, entry])
  );
  const workloads = Arr.groupBy(pods, ({ key }) => key);
  return { controllers, podsByUid, workloads };
};

type Entry = ReturnType<typeof observeWorkloads>["workloads"][string][number];
export type PlacementImpact = {
  -readonly [
    K in keyof Pick<
      Impact,
      | "capacityBlockers"
      | "confirmedSurvivors"
      | "dependentRoutes"
      | "sameHostReplicas"
      | "singleHostOrPinnedOutages"
      | "unknowns"
    >
  ]: Impact[K][number][];
};
interface WorkloadContext {
  readonly node: string;
  readonly storageLost: (entry: Entry) => boolean;
  readonly canKeepRunning: (entry: Entry) => boolean;
  readonly controllers: ReturnType<typeof observeWorkloads>["controllers"];
  readonly requestOf: (pod: Pod) => Requests;
  readonly remaining: readonly PlacementNode[];
}
const lacksCapacity = (
  { pod, workload }: Entry,
  { controllers, requestOf, remaining }: WorkloadContext
) => {
  if (workload === undefined || !controllers.has(workload.uid)) {
    return false;
  }
  const request = requestOf(pod);
  return remaining.every(
    (other) =>
      other.cpu - other.requests.cpu < request.cpu ||
      other.memory - other.requests.memory < request.memory
  );
};
const assessWorkload = (
  replicas: readonly Entry[],
  context: WorkloadContext,
  impact: PlacementImpact
) => {
  const { node, storageLost, canKeepRunning, remaining } = context;
  const {
    capacityBlockers,
    confirmedSurvivors,
    sameHostReplicas,
    singleHostOrPinnedOutages,
    unknowns,
  } = impact;
  const affected = replicas.filter(
    (entry) => entry.pod.spec.nodeName === node || storageLost(entry)
  );
  const [first] = affected;
  if (first === undefined) {
    return;
  }
  const { name } = first;
  const placements = replicas.flatMap(({ pod }) => pod.spec.nodeName ?? []);
  const count = placements.filter((host) => host === node).length;
  const onlyOnTarget = count > 0 && count === placements.length;
  if (count > 1) {
    sameHostReplicas.push({
      detail: "These copies share one machine and would stop together.",
      replicaCount: count,
      workload: name,
    });
  }
  const pinned = affected.some(storageLost);
  if (pinned || onlyOnTarget) {
    singleHostOrPinnedOutages.push({
      kind: "workload",
      name,
      reason: pinned
        ? "An affected copy depends on storage tied to this machine."
        : "All observed copies assigned to machines are on this one. Expect an interruption even if replacements can start elsewhere.",
    });
  }
  if (replicas.some(canKeepRunning)) {
    confirmedSurvivors.push({
      kind: "workload",
      name,
      reason: "A ready copy is already running on another reachable machine.",
    });
  } else if (!onlyOnTarget) {
    unknowns.push({
      kind: "workload",
      name,
      reason:
        "No ready copy with verified placement and storage was found on another reachable machine.",
    });
  }
  if (!pinned && affected.some((entry) => lacksCapacity(entry, context))) {
    capacityBlockers.push({
      kind: "workload",
      name,
      reason:
        remaining.length === 0
          ? "No other reachable machine was observed accepting new work."
          : "No other reachable machine accepting new work has observed room for at least one affected copy.",
    });
  }
};

const serviceRoutes = (observations: FleetObservations) => {
  const slices = Arr.groupBy(observations.endpointSlices, ({ metadata }) =>
    scoped({
      name: metadata.labels?.["kubernetes.io/service-name"] ?? "",
      namespace: metadata.namespace,
    })
  );
  const routesByService = new Map<string, Set<string>>();
  for (const { metadata, spec } of observations.ingresses) {
    const backends = [
      spec?.defaultBackend,
      ...(spec?.rules ?? []).flatMap((rule) =>
        (rule.http?.paths ?? []).map(({ backend }) => backend)
      ),
    ];
    for (const backend of backends) {
      if (backend?.service === undefined) {
        continue;
      }
      const key = scoped({
        name: backend.service.name,
        namespace: metadata.namespace,
      });
      const routes = routesByService.get(key) ?? new Set<string>();
      routes.add(
        publicName(metadata.namespace, metadata.name, "An unnamed route")
      );
      routesByService.set(key, routes);
    }
  }
  return { routesByService, slices };
};

export const observePlacement = (observations: FleetObservations) => {
  const { storageCapacity, storageFor, volumes } = observeStorage(observations);
  const { controllers, podsByUid, workloads } = observeWorkloads(
    observations,
    storageFor
  );
  const { routesByService, slices } = serviceRoutes(observations);
  const assess = (
    node: string,
    nodes: readonly PlacementNode[],
    requestOf: (pod: Pod) => Requests
  ) => {
    const sameHostReplicas: Impact["sameHostReplicas"][number][] = [];
    const singleHostOrPinnedOutages: ImpactItem[] = [];
    const confirmedSurvivors: ImpactItem[] = [];
    const unknowns: ImpactItem[] = [];
    const capacityBlockers: ImpactItem[] = [];
    const dependentRoutes: ImpactItem[] = [];
    const impact = {
      capacityBlockers,
      confirmedSurvivors,
      dependentRoutes,
      sameHostReplicas,
      singleHostOrPinnedOutages,
      unknowns,
    };
    const ready = new Set(
      nodes.filter((other) => other.ready).map(({ id }) => id)
    );
    const remaining = nodes.filter(
      (other) => other.id !== node && other.schedulable
    );
    const storageLost = (entry: Entry) =>
      entry.storage.some((dependency) => dependency.node === node);
    const canKeepRunning = (entry: Entry) =>
      entry.pod.spec.nodeName !== undefined &&
      entry.pod.spec.nodeName !== node &&
      ready.has(entry.pod.spec.nodeName) &&
      entry.pod.metadata.deletionTimestamp === undefined &&
      entry.pod.status?.conditions?.some(
        ({ type, status }) => type === "Ready" && status === "True"
      ) === true &&
      entry.storage.every(
        ({ node: tied, uncertain }) => !uncertain && tied !== node
      );

    for (const replicas of Object.values(workloads)) {
      assessWorkload(
        replicas,
        {
          canKeepRunning,
          controllers,
          node,
          remaining,
          requestOf,
          storageLost,
        },
        impact
      );
    }
    for (const [name, entry] of volumes) {
      if (entry.node === node) {
        singleHostOrPinnedOutages.push({
          kind: "storage",
          name: publicId(name) ? name : "An unnamed volume",
          reason: "This volume can only be mounted on this machine.",
        });
      }
    }
    for (const { metadata } of observations.services) {
      const key = scoped(metadata);
      assessService(
        (slices[key] ?? []).flatMap((slice) => slice.endpoints),
        routesByService.get(key),
        publicName(metadata.namespace, metadata.name, "An unnamed service"),
        node,
        (uid) => podsByUid.get(uid),
        canKeepRunning,
        impact
      );
    }
    return impact;
  };
  return { assess, storageCapacity };
};
