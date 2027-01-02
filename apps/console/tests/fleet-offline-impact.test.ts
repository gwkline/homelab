import { it } from "@effect/vitest";
import { simulateOfflineImpact } from "@homelab/domain/machine-fleet";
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
