import { it } from "@effect/vitest";
import { evaluateFleetSnapshot } from "@homelab/domain/machine-fleet";
import { Schema } from "effect";
import { expect } from "vitest";

import type { FleetObservations } from "../server/src/fleet-observations.ts";
import {
  projectFleetSnapshot,
  serializeFleetSnapshot,
} from "../server/src/fleet-publisher.ts";
import {
  syntheticFleet,
  syntheticInventory,
} from "./support/fleet-observations.ts";

const now = 1_796_292_000_000;
// slop: the synchronous unit assertion decodes the JSON bytes returned by the producer.
const decodeJson = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Unknown)
);
const fixture = syntheticFleet(now);
const mib = 1024 ** 2;
const gib = 1024 ** 3;
it("validates an empty fleet without assuming inventory hosts exist", () => {
  const empty = {
    claims: [],
    deployments: [],
    endpointSlices: [],
    ingresses: [],
    leases: [],
    nodes: [],
    pods: [],
    replicaSets: [],
    services: [],
    statefulSets: [],
    volumes: [],
  };
  const projection = projectFleetSnapshot(empty, undefined, now);
  expect(
    evaluateFleetSnapshot(
      decodeJson(serializeFleetSnapshot(projection, now)),
      now
    )
  ).toMatchObject({
    status: "ok",
    snapshot: { hosts: [] },
  });
});

it("reports real capacity, separate host placement, and local storage impact", () => {
  const projection = projectFleetSnapshot(fixture, syntheticInventory, now);
  const raw = serializeFleetSnapshot(projection, now);
  expect(evaluateFleetSnapshot(decodeJson(raw), now).status).toBe("ok");
  expect(raw).not.toMatch(
    /192\.0\.2\.42|hidden-volume|hidden-hardware|nvidia\.com/u
  );
  const [first, second, wifiOne, wifiTwo] = projection.hosts;
  expect(first).toMatchObject({
    actualRole: "control-plane-server",
    compute: {
      allocatableCpuCores: 3.5,
      allocatableMemoryBytes: 8 * gib,
      gpu: {
        allocatableDevices: "unknown",
        availableVramBytes: "unknown",
        installed: "unknown",
        model: null,
      },
      requestedCpuCores: 1.225,
      requestedMemoryBytes: 704 * mib,
    },
    draining: false,
    enrollment: "enrolled",
    id: "agent-1",
    lastSeenAt: "2026-12-03T09:59:45.000Z",
    modelEligibility: {
      reason: expect.stringContaining("not measured"),
      status: "unknown",
    },
    storage: {
      physicalVolumes: { capacityBytes: 10 * gib, freeBytes: "unknown" },
      pvcs: { capacityBytes: 8 * gib },
    },
  });
  expect(first?.offlineImpact).toMatchObject({
    confirmedSurvivors: [
      { kind: "workload", name: "mirror (demo)" },
      { kind: "service", name: "mirror (demo)" },
    ],
    dependentRoutes: [
      {
        name: "archive-route (demo)",
        reason: expect.stringContaining("Expect an interruption"),
      },
    ],
    maintenanceBlockers: expect.arrayContaining([
      {
        code: "SOLE_CONTROL_PLANE",
        observedAt: new Date(now).toISOString(),
        summary: expect.any(String),
      },
    ]),
    quorumImpact: {
      status: "single-server-risk",
      votingServersTotal: "unknown",
    },
    sameHostReplicas: [{ replicaCount: 2, workload: "replica (demo)" }],
    singleHostOrPinnedOutages: expect.arrayContaining([
      {
        kind: "workload",
        name: "archive (demo)",
        reason: expect.stringContaining("storage tied to this machine"),
      },
      {
        kind: "storage",
        name: "archive-disk",
        reason: expect.stringContaining("only be mounted"),
      },
      {
        kind: "service",
        name: "archive (demo)",
        reason: expect.stringContaining("interruption"),
      },
    ]),
  });
  expect(second).toMatchObject({
    actualRole: "worker",
    declaredRole: "unknown",
  });
  for (const wifi of [wifiOne, wifiTwo]) {
    expect(wifi).toMatchObject({
      actualRole: "unregistered",
      availability: "opportunistic",
      compute: { allocatableCpuCores: "unknown", requestedCpuCores: "unknown" },
      declaredRole: "worker",
      enrollment: "pending",
      lastSeenAt: null,
      offlineImpact: {
        confirmedSurvivors: [],
        unknowns: expect.arrayContaining([
          {
            kind: "unknown",
            name: "On-demand availability",
            reason: expect.stringContaining("intentionally be asleep"),
          },
          {
            kind: "unknown",
            name: "Cluster enrollment",
            reason: expect.stringContaining("not registered"),
          },
        ]),
      },
    });
  }
  expect(
    projectFleetSnapshot(fixture, undefined, now).hosts.map(({ id }) => id)
  ).toEqual(["agent-1", "agent-2"]);
});

it("distinguishes stale contact, no contact, and unreachable; does not use them as surviving capacity", () => {
  const stale = new Date(now - 600_000).toISOString();
  const input: FleetObservations = {
    ...fixture,
    leases: [
      { metadata: { name: "agent-1" }, spec: { renewTime: stale } },
      ...fixture.leases.filter(({ metadata }) => metadata.name === "agent-2"),
    ],
    nodes: [
      ...fixture.nodes.map((node) =>
        node.metadata.name === "agent-2"
          ? {
              ...node,
              spec: {
                taints: [
                  {
                    effect: "NoSchedule",
                    key: "node.kubernetes.io/unreachable",
                  },
                ],
                unschedulable: true,
              },
            }
          : node
      ),
      { metadata: { name: "partial" } },
    ],
  };
  const [first, second, partial] = projectFleetSnapshot(
    input,
    undefined,
    now
  ).hosts;
  expect(first?.offlineImpact).toMatchObject({
    capacityBlockers: expect.arrayContaining([
      {
        kind: "workload",
        name: "replica (demo)",
        reason: expect.stringContaining("No other reachable machine"),
      },
    ]),
    confirmedSurvivors: [],
    unknowns: expect.arrayContaining([
      {
        kind: "unknown",
        name: "Machine readiness",
        reason: expect.stringContaining("stale"),
      },
    ]),
  });
  expect(second).toMatchObject({
    draining: true,
    offlineImpact: {
      unknowns: expect.arrayContaining([
        {
          kind: "unknown",
          name: "Machine readiness",
          reason: expect.stringContaining("cannot reach"),
        },
      ]),
    },
  });
  expect(partial).toMatchObject({
    actualRole: "unknown",
    compute: { allocatableCpuCores: "unknown", requestedCpuCores: 0 },
    lastSeenAt: null,
    offlineImpact: {
      unknowns: expect.arrayContaining([
        {
          kind: "unknown",
          name: "Machine readiness",
          reason: expect.stringContaining("No contact time"),
        },
      ]),
    },
  });
});

it("uses reported GPU counts only and refuses unsafe or expired output", () => {
  const input = {
    ...fixture,
    nodes: [
      {
        metadata: { name: "agent-1" },
        status: { allocatable: { "nvidia.com/gpu": "1" } },
      },
      { metadata: { name: "192.0.2.1" } },
    ],
  };
  const projected = projectFleetSnapshot(input, undefined, now);
  expect(projected.hosts).toHaveLength(1);
  const [host] = projected.hosts;
  expect(host).toMatchObject({
    compute: {
      gpu: {
        allocatableDevices: 1,
        availableVramBytes: "unknown",
        installed: "unknown",
        model: null,
      },
    },
    modelEligibility: { status: "unknown" },
  });
  expect(() => serializeFleetSnapshot(projected, now + 901_000)).toThrow(
    "publication validation"
  );
  expect.assert(host !== undefined);
  expect(() =>
    serializeFleetSnapshot(
      { ...projected, hosts: [{ ...host, id: "192.0.2.1" }] },
      now
    )
  ).toThrow("publication validation");
});
