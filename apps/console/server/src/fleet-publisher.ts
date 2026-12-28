import type { DeclaredHostIntent, FleetInventory } from "@homelab/domain/fleet";
import { evaluateFleetSnapshot } from "@homelab/domain/machine-fleet";
import type {
  MachineFleetHost,
  MachineFleetSnapshot,
} from "@homelab/domain/machine-fleet";

import {
  actualRole,
  computeOf,
  declaredRole,
  enrollment,
  gpuOf,
  observeNode,
  quorumImpact,
  requestOf,
} from "./fleet-host-evidence.ts";
import { machineEvidence } from "./fleet-maintenance-evidence.ts";
import type { FleetObservations } from "./fleet-observations.ts";
import { livePod, observePlacement, publicId } from "./fleet-placement.ts";

const maxAgeSeconds = 900;
const storageUnknown = {
  capacityBytes: "unknown",
  freeBytes: "unknown",
  usedBytes: "unknown",
} as const;

export const projectFleetSnapshot = (
  observations: FleetObservations,
  inventory: FleetInventory | undefined,
  nowMs: number
): MachineFleetSnapshot => {
  const generatedAt = new Date(nowMs).toISOString();
  const intent = new Map<string, DeclaredHostIntent>();
  for (const declaration of inventory?.hosts ?? []) {
    if (intent.has(declaration.id)) {
      // slop: the pure projector rejects invalid inventory; the runner catches this before publication.
      throw new Error(
        "Fleet inventory has more than one declaration for a machine."
      );
    }
    intent.set(declaration.id, declaration);
  }
  const leases = new Map(
    observations.leases.map(
      ({ metadata, spec }) => [metadata.name, spec?.renewTime] as const
    )
  );
  const requests = new Map<string, ReturnType<typeof requestOf>>();
  for (const pod of observations.pods) {
    const { nodeName } = pod.spec;
    if (nodeName !== undefined && livePod(pod)) {
      const existing = requests.get(nodeName) ?? { cpu: 0, memory: 0 };
      const request = requestOf(pod);
      requests.set(nodeName, {
        cpu: existing.cpu + request.cpu,
        memory: existing.memory + request.memory,
      });
    }
  }
  const nodes = new Map(
    observations.nodes.map((node) => {
      const id = node.metadata.name;
      return [
        id,
        observeNode(
          node,
          intent.get(id),
          leases.get(id),
          requests.get(id),
          nowMs
        ),
      ] as const;
    })
  );
  const placement = observePlacement(observations);
  const placementNodes = [...nodes.values()].map((entry) => entry.placement);
  const controlPlanes = [...nodes.values()].filter(
    ({ node }) => actualRole(node) === "control-plane-server"
  );
  const ids = new Set([...nodes.keys(), ...intent.keys()]);
  const publicIds = [...ids].filter(publicId).toSorted();
  const hosts = publicIds.map((id): MachineFleetHost => {
    const entry = nodes.get(id);
    const declared = intent.get(id);
    const role = actualRole(entry?.node);
    const opportunistic = declared?.availability === "intermittent";
    const gpu = gpuOf(entry?.node);
    const storage = entry === undefined ? null : placement.storageCapacity(id);
    const impact = placement.assess(id, placementNodes, requestOf);
    const onlyServer =
      role === "control-plane-server" && controlPlanes.length === 1;
    const evidence = machineEvidence(
      entry,
      generatedAt,
      opportunistic,
      onlyServer,
      impact.singleHostOrPinnedOutages.length > 0,
      publicIds.length < ids.size
    );
    return {
      actualRole: role,
      availability: opportunistic
        ? "opportunistic"
        : (declared?.availability ?? "unknown"),
      compute: computeOf(entry?.placement, gpu),
      declaredRole: declaredRole(declared),
      draining: entry?.cordoned ?? "unknown",
      enrollment: enrollment(entry !== undefined, declared),
      id,
      lastSeenAt: entry?.seen.lastSeenAt ?? null,
      modelEligibility: {
        reason:
          gpu.allocatableDevices === "unknown"
            ? "No supported GPU device count was reported. Model support and free video memory were not measured."
            : "The cluster reported a device count, not model support or free video memory.",
        status: "unknown",
      },
      offlineImpact: {
        ...impact,
        assessedAt: generatedAt,
        maintenanceBlockers: evidence.maintenanceBlockers,
        quorumImpact: quorumImpact(onlyServer),
        unknowns: [...impact.unknowns, ...evidence.unknowns],
      },
      storage: {
        physicalVolumes: {
          ...storageUnknown,
          capacityBytes: storage?.physicalVolumes ?? "unknown",
        },
        pvcs: { ...storageUnknown, capacityBytes: storage?.pvcs ?? "unknown" },
        scratch: storageUnknown,
        system: storageUnknown,
      },
    };
  });
  return { generatedAt, hosts, maxAgeSeconds, schemaVersion: "1" };
};

export const serializeFleetSnapshot = (
  snapshot: MachineFleetSnapshot,
  nowMs: number
) => {
  const evaluated = evaluateFleetSnapshot(snapshot, nowMs);
  if (evaluated.status !== "ok") {
    // slop: the pure serializer rejects invalid output before the runner can write it.
    throw new Error("Fleet snapshot did not pass publication validation.");
  }
  const json = JSON.stringify(evaluated.snapshot);
  // Leave room for ConfigMap metadata and refuse to replace the last good file
  // with a snapshot the API or reader cannot accept.
  if (Buffer.byteLength(json) > 1024 * 1024 - 4096) {
    // slop: the pure serializer rejects oversized output before the runner can write it.
    throw new Error("Fleet snapshot exceeds the publication size limit.");
  }
  return json;
};
