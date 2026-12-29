import { parseMemoryQuantity } from "@homelab/domain/quantity";

import type { FleetObservations } from "./fleet-observations.ts";

type Pod = FleetObservations["pods"][number];
type Volume = FleetObservations["volumes"][number];
const hostname = "kubernetes.io/hostname";
export const scoped = (meta: { namespace: string; name: string }) =>
  `${meta.namespace}/${meta.name}`;

const pinnedNode = (volume: Volume, nodes: FleetObservations["nodes"]) => {
  const terms = volume.spec.nodeAffinity?.required?.nodeSelectorTerms;
  if (terms === undefined || terms.length === 0) {
    return null;
  }
  // A term can constrain several labels, but a unique hostname or node name is
  // required in every alternative before attributing the volume to one host.
  const matches = terms.map((term) => {
    const selector = term.matchFields?.find(
      ({ key, operator, values }) =>
        key === "metadata.name" && operator === "In" && values?.length === 1
    );
    const byName = selector?.values?.[0];
    if (byName !== undefined) {
      return byName;
    }
    const label = term.matchExpressions?.find(
      ({ key, operator, values }) =>
        key === hostname && operator === "In" && values?.length === 1
    )?.values?.[0];
    const candidates = nodes.filter(
      ({ metadata }) =>
        label !== undefined && metadata.labels?.[hostname] === label
    );
    return candidates.length === 1 ? candidates[0]?.metadata.name : undefined;
  });
  const [first] = matches;
  return first !== undefined && matches.every((match) => match === first)
    ? first
    : null;
};

export const observeStorage = (observations: FleetObservations) => {
  const volumes = new Map(
    observations.volumes.map((volume) => [
      volume.metadata.name,
      { node: pinnedNode(volume, observations.nodes), volume },
    ])
  );
  const claims = new Map(
    observations.claims.map((claim) => [
      scoped(claim.metadata),
      {
        claim,
        volume:
          claim.status?.phase === "Bound"
            ? volumes.get(claim.spec?.volumeName ?? "")
            : undefined,
      },
    ])
  );
  const storageFor = (pod: Pod) =>
    (pod.spec.volumes ?? []).flatMap((volume) => {
      if (volume.hostPath !== undefined) {
        return [{ node: pod.spec.nodeName, uncertain: false }];
      }
      if (volume.persistentVolumeClaim === undefined) {
        return [];
      }
      const bound = claims.get(
        scoped({
          name: volume.persistentVolumeClaim.claimName,
          namespace: pod.metadata.namespace,
        })
      )?.volume;
      return [
        {
          node: bound?.node,
          uncertain:
            bound === undefined ||
            (bound.node === null &&
              (bound.volume.spec.local !== undefined ||
                bound.volume.spec.hostPath !== undefined ||
                bound.volume.spec.nodeAffinity !== undefined)),
        },
      ];
    });

  const storageCapacity = (node: string) => ({
    physicalVolumes: sumStorage(
      [...volumes.values()]
        .filter((entry) => entry.node === node)
        .map(({ volume }) => volume.spec.capacity?.storage)
    ),
    pvcs: sumStorage(
      [...claims.values()]
        .filter((entry) => entry.volume?.node === node)
        .map(({ claim }) => claim.status?.capacity?.storage)
    ),
  });

  return { storageCapacity, storageFor, volumes };
};

const sumStorage = (
  values: readonly (string | undefined)[]
): number | "unknown" => {
  const quantities = values.map((value) => parseMemoryQuantity(value ?? ""));
  return quantities.length > 0 &&
    quantities.every((value) => value >= 0 && Number.isFinite(value))
    ? quantities.reduce((sum, value) => sum + value, 0)
    : "unknown";
};
