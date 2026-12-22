import type { IngressWithRoutes } from "@homelab/api/services";
import type { StatefulSetInventory } from "@homelab/api/workloads";
import type { PodSummary } from "@homelab/domain/pod";

interface RuntimeReadiness {
  readonly detail?: string;
  readonly kind: "ok" | "neutral" | "warn";
  readonly label: string;
}

interface Launch {
  readonly host: string;
  readonly url: string;
}

export const maxT3CodePromptLength = 8000;

const maxT3CodePromptPathLength = 8192;

export const t3CodePromptLink = (draft: string) => {
  const prompt = draft.trim();
  if (prompt.length === 0) {
    return { kind: "empty" } as const;
  }
  if (prompt.length > maxT3CodePromptLength) {
    return { kind: "too-long" } as const;
  }
  const path = `/new?${new URLSearchParams({ prompt })}`;
  return path.length > maxT3CodePromptPathLength
    ? ({ kind: "too-long" } as const)
    : ({ kind: "ready", path } as const);
};

export interface T3CodeRuntime {
  readonly launches: readonly Launch[];
  readonly name: string;
  readonly namespace: string;
  readonly pods: readonly PodSummary[];
  readonly readiness: RuntimeReadiness;
  readonly workload?: StatefulSetInventory;
}

type Identity = Pick<T3CodeRuntime, "name" | "namespace">;

const keyOf = ({ name, namespace }: Identity) => `${namespace}/${name}`;
const isT3Code = (name: string) => name.toLowerCase().includes("t3code");
const withoutOrdinal = (name: string) => name.replace(/-\d+$/u, "");

const launchFor = (host: string | null): Launch[] =>
  host !== null &&
  host === host.trim() &&
  /^(?:[a-z\d-]+\.)*[a-z\d-]+$/iu.test(host)
    ? [{ host, url: `https://${host}` }]
    : [];

const readinessOf = (
  workload: StatefulSetInventory | undefined,
  pods: readonly PodSummary[],
  podsLive: boolean
): RuntimeReadiness => {
  if (workload === undefined) {
    return { kind: "neutral", label: "Readiness unknown" };
  }
  const { desiredReplicas: target, readyReplicas: ready } = workload;
  if (target === 0) {
    const remaining = pods.filter(
      ({ phase }) => phase !== "Succeeded" && phase !== "Failed"
    ).length;
    if (ready > 0 || remaining > 0) {
      return {
        detail: `${ready} ready · target of zero`,
        kind: "warn",
        label: "Instances still observed",
      };
    }
    return podsLive
      ? { kind: "neutral", label: "Scaled to zero" }
      : {
          detail: "Instance data unavailable",
          kind: "neutral",
          label: "Target of zero",
        };
  }
  const detail =
    ready > target
      ? `${ready} ready · target of ${target}`
      : `${ready} of ${target} ready`;
  if (ready >= target) {
    return { detail, kind: "ok", label: "Ready" };
  }
  const starting = pods.some(
    ({ phase, waitingReason }) => phase === "Pending" && waitingReason === null
  );
  return { detail, kind: "warn", label: starting ? "Starting" : "Not ready" };
};

const belongsTo = (pod: PodSummary, workload: StatefulSetInventory) =>
  pod.namespace === workload.namespace &&
  pod.name !== workload.name &&
  withoutOrdinal(pod.name) === workload.name &&
  (!pod.owners?.some((owner) => owner.controller) ||
    pod.owners.some(
      (owner) =>
        owner.controller &&
        owner.kind === "StatefulSet" &&
        owner.name === workload.name &&
        (workload.uid === undefined || owner.uid === workload.uid)
    ));

export const t3CodeRuntimes = (
  workloads: readonly StatefulSetInventory[],
  ingresses: readonly IngressWithRoutes[],
  pods: readonly PodSummary[],
  podsLive: boolean
): readonly T3CodeRuntime[] => {
  const sets = new Map(
    workloads
      .filter(({ name, runsT3Code }) => isT3Code(name) || runsT3Code)
      .map((workload) => [keyOf(workload), workload])
  );
  const routesByRuntime = new Map<string, Launch[]>();
  const standalone: T3CodeRuntime[] = [];
  for (const { ingress, routes } of ingresses) {
    const backends = routes.map(({ service }) => service);
    const names = [...backends, ingress.name];
    const workload = names
      .map(
        (name) =>
          sets.get(
            keyOf({ name: withoutOrdinal(name), namespace: ingress.namespace })
          ) ?? sets.get(keyOf({ name, namespace: ingress.namespace }))
      )
      .find((candidate) => candidate !== undefined);
    const launches = launchFor(ingress.hostname);
    if (workload) {
      const key = keyOf(workload);
      routesByRuntime.set(key, [
        ...(routesByRuntime.get(key) ?? []),
        ...launches,
      ]);
    } else if (names.some(isT3Code)) {
      standalone.push({
        launches,
        name: ingress.name,
        namespace: ingress.namespace,
        pods: pods.filter(
          (pod) =>
            pod.namespace === ingress.namespace && names.includes(pod.name)
        ),
        readiness: readinessOf(undefined, [], podsLive),
      });
    }
  }
  return [
    ...standalone,
    ...[...sets.values()].map((workload) => {
      const instances = pods.filter((pod) => belongsTo(pod, workload));
      const launches = routesByRuntime.get(keyOf(workload)) ?? [];
      return {
        launches: [
          ...new Map(launches.map((launch) => [launch.url, launch])).values(),
        ],
        name: workload.name,
        namespace: workload.namespace,
        pods: instances,
        readiness: readinessOf(workload, instances, podsLive),
        workload,
      };
    }),
  ].toSorted((left, right) => keyOf(left).localeCompare(keyOf(right)));
};
