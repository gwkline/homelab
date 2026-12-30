import { assert, it } from "@effect/vitest";
import type { MachineFleetHost } from "@homelab/domain/machine-fleet";
import { DateTime, Effect } from "effect";

import { projectFleetSnapshot } from "../server/src/fleet-publisher.ts";
import {
  listFacts,
  offlineSummary,
  storageOf,
} from "../web/src/machines/fleet-evidence.ts";
import { syntheticFleet } from "./support/fleet-observations.ts";

const now = DateTime.toEpochMillis(DateTime.makeUnsafe("2026-12-01T10:00:00Z"));
const published = () =>
  projectFleetSnapshot(syntheticFleet(now), undefined, now);

const clear = (
  host: MachineFleetHost,
  impact: Partial<MachineFleetHost["offlineImpact"]>
): MachineFleetHost => ({
  ...host,
  offlineImpact: {
    ...host.offlineImpact,
    capacityBlockers: [],
    confirmedSurvivors: [],
    dependentRoutes: [],
    maintenanceBlockers: [],
    quorumImpact: { ...host.offlineImpact.quorumImpact, status: "safe" },
    singleHostOrPinnedOutages: [],
    unknowns: [],
    ...impact,
  },
});

const assess = (impact: Partial<MachineFleetHost["offlineImpact"]>): string => {
  const [host] = published().hosts;
  assert(host !== undefined);
  const value = clear(host, impact);
  return offlineSummary(value, [value], [{ name: value.id, ready: true }]);
};

const withImpact = (
  host: MachineFleetHost,
  outages: readonly string[],
  unknowns: MachineFleetHost["offlineImpact"]["unknowns"] = []
): MachineFleetHost =>
  clear(host, {
    singleHostOrPinnedOutages: outages.map((name) => ({
      kind: "service",
      name,
      reason: "Only here.",
    })),
    unknowns,
  });

it.effect("names what stops without repeating or hiding uncertainty", () =>
  Effect.sync(() => {
    const [host] = published().hosts;
    assert(host !== undefined);
    const live = published().hosts.map(({ id }) => ({ name: id, ready: true }));
    const summary = (value: MachineFleetHost) =>
      offlineSummary(
        value,
        [value],
        live.filter(({ name }) => name === value.id)
      );
    assert.strictEqual(
      summary(withImpact(host, ["a", "b", "a", "c", "d"])),
      "Stops a, b +2 more"
    );
    assert.strictEqual(summary(withImpact(host, [])), "No outage reported");
    assert.strictEqual(
      summary(
        withImpact(host, [], [{ kind: "unknown", name: "x", reason: "y" }])
      ),
      "Not verified"
    );
    assert.strictEqual(offlineSummary(undefined, [], null), "Not assessed");
    assert.strictEqual(
      offlineSummary(withImpact(host, []), [host], null),
      "Not verified"
    );
  })
);

it.effect("does not report a workload with a surviving copy as stopped", () =>
  Effect.sync(() => {
    const item = { kind: "workload", name: "a", reason: "r" } as const;
    assert.strictEqual(
      assess({
        confirmedSurvivors: [item],
        singleHostOrPinnedOutages: [item],
      }),
      "No outage reported"
    );
  })
);

it.effect("counts only the routes whose backend service stops", () =>
  Effect.sync(() => {
    assert.strictEqual(
      assess({
        dependentRoutes: [
          { kind: "route", name: "down", reason: "s: Only here." },
          { kind: "route", name: "up", reason: "This route depends on t." },
        ],
        singleHostOrPinnedOutages: [
          { kind: "service", name: "s", reason: "Only here." },
        ],
      }),
      "Stops s, down"
    );
  })
);

it.effect("names risks that stop no named workload", () =>
  Effect.sync(() => {
    const [host] = published().hosts;
    assert(host !== undefined);
    const item = { kind: "storage", name: "disk", reason: "r" } as const;
    const quorum = host.offlineImpact.quorumImpact;
    assert.strictEqual(
      assess({ singleHostOrPinnedOutages: [item] }),
      "Pinned volume: disk"
    );
    assert.strictEqual(
      assess({ capacityBlockers: [{ ...item, kind: "workload" }] }),
      "Capacity blocked"
    );
    assert.strictEqual(
      assess({
        maintenanceBlockers: [
          {
            code: "X",
            observedAt: host.offlineImpact.assessedAt,
            summary: "s",
          },
        ],
      }),
      "Review before maintenance"
    );
    assert.strictEqual(
      assess({
        quorumImpact: { ...quorum, status: "single-server-risk" },
      }),
      "Single-server risk"
    );
    assert.strictEqual(
      assess({ quorumImpact: { ...quorum, status: "quorum-loss" } }),
      "Quorum loss"
    );
  })
);

it.effect("omits unmeasured signals instead of listing them as unknown", () =>
  Effect.sync(() => {
    const [host] = published().hosts;
    assert(host !== undefined);
    const facts = listFacts(host);
    assert.isUndefined(facts.gpu);
    assert.isUndefined(facts.model);
    assert.isUndefined(facts.availability);
    assert.isDefined(facts.cpu);
    assert.strictEqual(storageOf(host)[0]?.value, "Not measured");
  })
);

it.effect("qualifies every claim drawn from an unverified assessment", () =>
  Effect.sync(() => {
    const [host] = published().hosts;
    assert(host !== undefined);
    const quorum = host.offlineImpact.quorumImpact;
    const dropped = (value: MachineFleetHost) =>
      offlineSummary(value, [value], null);
    for (const [status, label] of [
      ["quorum-loss", "Quorum loss"],
      ["single-server-risk", "Single-server risk"],
    ] as const) {
      assert.strictEqual(
        dropped(clear(host, { quorumImpact: { ...quorum, status } })),
        `${label} (unverified)`
      );
    }
    assert.strictEqual(
      dropped(withImpact(host, ["a"])),
      "Stops a (unverified)"
    );
    assert.strictEqual(dropped(withImpact(host, [])), "Not verified");
  })
);
