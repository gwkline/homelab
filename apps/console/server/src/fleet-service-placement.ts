import type { FleetObservations } from "./fleet-observations.ts";
import type { ImpactItem, PlacementImpact } from "./fleet-placement.ts";
import type { observeStorage } from "./fleet-storage-placement.ts";

type Endpoint =
  FleetObservations["endpointSlices"][number]["endpoints"][number];
interface PlacedPod {
  readonly pod: FleetObservations["pods"][number];
  readonly storage: ReturnType<ReturnType<typeof observeStorage>["storageFor"]>;
}
const endpointPod = <T extends PlacedPod>(
  endpoint: Endpoint,
  getPod: (uid: string) => T | undefined
) =>
  endpoint.targetRef?.kind === "Pod" && endpoint.targetRef.uid !== undefined
    ? getPod(endpoint.targetRef.uid)
    : undefined;
const serviceReason = (survives: boolean, onlyOnTarget: boolean) => {
  if (survives) {
    return "A ready backend is already running on another reachable machine.";
  }
  return onlyOnTarget
    ? "All observed ready backends are on this machine. Expect an interruption."
    : "No surviving backend could be verified from the service and placement observations.";
};

const serving = (endpoint: Endpoint) =>
  endpoint.conditions?.ready === true &&
  endpoint.conditions.terminating !== true;

export const assessService = <T extends PlacedPod>(
  endpoints: readonly Endpoint[],
  routes: ReadonlySet<string> | undefined,
  name: string,
  node: string,
  getPod: (uid: string) => T | undefined,
  canKeepRunning: (pod: T) => boolean,
  {
    confirmedSurvivors,
    dependentRoutes,
    singleHostOrPinnedOutages,
    unknowns,
  }: PlacementImpact
) => {
  const target = (endpoint: Endpoint) => endpointPod(endpoint, getPod);
  const onTarget = endpoints.some(
    (endpoint) =>
      (endpoint.nodeName ?? target(endpoint)?.pod.spec.nodeName) === node ||
      target(endpoint)?.storage.some(({ node: tied }) => tied === node)
  );
  if (
    !onTarget &&
    endpoints.length > 0 &&
    endpoints.every(
      (endpoint) =>
        target(endpoint) !== undefined ||
        (endpoint.nodeName !== undefined && endpoint.nodeName !== node)
    )
  ) {
    return;
  }
  const readyEndpoints = endpoints.filter(serving);
  const survives = readyEndpoints.some((endpoint) => {
    const entry = target(endpoint);
    return entry !== undefined && canKeepRunning(entry);
  });
  const onlyOnTarget =
    readyEndpoints.length > 0 &&
    readyEndpoints.every(
      (endpoint) =>
        (endpoint.nodeName ?? target(endpoint)?.pod.spec.nodeName) === node
    );
  const reason = serviceReason(survives, onlyOnTarget);
  const item: ImpactItem = { kind: "service", name, reason };
  if (survives) {
    confirmedSurvivors.push(item);
  } else if (onlyOnTarget) {
    singleHostOrPinnedOutages.push(item);
  } else if (onTarget || routes !== undefined) {
    unknowns.push(item);
  }
  for (const route of routes ?? []) {
    dependentRoutes.push({
      kind: "route",
      name: route,
      reason: survives
        ? `This route depends on ${name}.`
        : `${name}: ${reason}`,
    });
  }
};
