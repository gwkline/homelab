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

const withImpact = (
  host: MachineFleetHost,
  outages: readonly string[],
  unknowns: MachineFleetHost["offlineImpact"]["unknowns"] = []
): MachineFleetHost => ({
  ...host,
  offlineImpact: {
    ...host.offlineImpact,
    singleHostOrPinnedOutages: outages.map((name) => ({
      kind: "service",
      name,
      reason: "Only here.",
    })),
    unknowns,
  },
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
