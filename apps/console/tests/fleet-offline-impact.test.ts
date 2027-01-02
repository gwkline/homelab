import { it } from "@effect/vitest";
import {
  evaluateFleetSnapshot,
  simulateOfflineImpact,
} from "@homelab/domain/machine-fleet";
import { DateTime } from "effect";
import { expect } from "vitest";

import { projectFleetSnapshot } from "../server/src/fleet-publisher.ts";
import { syntheticFleet } from "./support/fleet-observations.ts";

const now = 1_796_292_000_000;
const fixture = syntheticFleet(now);
const routedFleet = {
  ...fixture,
  ingresses: [
    ...fixture.ingresses,
    {
      metadata: { name: "mirror-route", namespace: "demo" },
      spec: { defaultBackend: { service: { name: "mirror" } } },
    },
  ],
};

it("keeps route dependencies without claiming backend readiness after compound loss", () => {
  const { hosts } = projectFleetSnapshot(routedFleet, undefined, now);
  const host = hosts.find(({ id }) => id === "agent-1");
  expect.assert(host !== undefined);
  expect(host.offlineImpact.confirmedSurvivors).toContainEqual({
    kind: "service",
    name: "mirror (demo)",
    reason: "A ready backend is already running on another reachable machine.",
  });
  const impact = simulateOfflineImpact(host, hosts, [
    { name: "agent-1", ready: true },
    { name: "agent-2", ready: false },
  ]);
  expect(impact.confirmedSurvivors).toEqual([]);
  expect(impact.dependentRoutes).toContainEqual({
    kind: "route",
    name: "mirror-route (demo)",
    reason: "This route depends on mirror (demo).",
  });
});

it("warns of a service and route interruption when only the selected host has a ready backend", () => {
  const projection = projectFleetSnapshot(
    {
      ...routedFleet,
      endpointSlices: routedFleet.endpointSlices.map((slice) => ({
        ...slice,
        endpoints: slice.endpoints.map((endpoint) =>
          endpoint.nodeName === "agent-2"
            ? { ...endpoint, conditions: { ready: false } }
            : endpoint
        ),
      })),
    },
    undefined,
    now
  );
  const impact = projection.hosts.find(
    ({ id }) => id === "agent-1"
  )?.offlineImpact;
  expect(impact?.singleHostOrPinnedOutages).toContainEqual({
    kind: "service",
    name: "mirror (demo)",
    reason: expect.stringContaining("Expect an interruption"),
  });
  expect(impact?.dependentRoutes).toContainEqual({
    kind: "route",
    name: "mirror-route (demo)",
    reason: expect.stringContaining("Expect an interruption"),
  });
});

it("warns of a workload interruption when another copy has not been scheduled", () => {
  const projection = projectFleetSnapshot(
    {
      ...fixture,
      pods: fixture.pods.map((pod) =>
        pod.metadata.name === "mirror-two"
          ? {
              ...pod,
              spec: { containers: pod.spec.containers },
              status: { phase: "Pending" },
            }
          : pod
      ),
    },
    undefined,
    now
  );
  const impact = projection.hosts.find(
    ({ id }) => id === "agent-1"
  )?.offlineImpact;
  expect(impact?.singleHostOrPinnedOutages).toContainEqual({
    kind: "workload",
    name: "mirror (demo)",
    reason: expect.stringContaining("Expect an interruption"),
  });
  expect(impact?.confirmedSurvivors).not.toContainEqual(
    expect.objectContaining({ kind: "workload", name: "mirror (demo)" })
  );
});

it.each([
  ["safe", "unknown", "Quorum for current conditions"],
  ["unknown", "unknown", "Quorum for current conditions"],
  ["single-server-risk", "single-server-risk", "Published assessment: "],
  ["quorum-loss", "quorum-loss", "Published assessment: "],
] as const)(
  "stops vouching for an expired %s quorum assessment in a fresh snapshot",
  (published, status, summary) => {
    const snapshot = projectFleetSnapshot(fixture, undefined, now);
    const later = now + (snapshot.maxAgeSeconds + 1) * 1000;
    const result = evaluateFleetSnapshot(
      {
        ...snapshot,
        generatedAt: DateTime.formatIso(DateTime.makeUnsafe(later)),
        hosts: snapshot.hosts.map((host) => ({
          ...host,
          offlineImpact: {
            ...host.offlineImpact,
            quorumImpact: {
              status: published,
              summary: "Two of three voters remain.",
              votingServersRemaining: 2,
              votingServersTotal: 3,
            },
          },
        })),
      },
      later
    );
    expect(result.status).toBe("ok");
    const quorum = result.snapshot?.hosts[0]?.offlineImpact.quorumImpact;
    expect(quorum).toMatchObject({
      status,
      votingServersRemaining: "unknown",
      votingServersTotal: 3,
    });
    expect(quorum?.summary).toContain(summary);
    const host = result.snapshot?.hosts[0];
    expect.assert(host !== undefined);
    const dropped = simulateOfflineImpact(host, [host], null).quorumImpact;
    expect(dropped.summary).toBe(quorum?.summary);
  }
);
