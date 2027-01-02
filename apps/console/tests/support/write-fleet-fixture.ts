import { NodeRuntime } from "@effect/platform-node";
import { Clock, Effect } from "effect";

import { writePublishedFleetSnapshot } from "../../server/src/fleet-publication.ts";
import {
  projectFleetSnapshot,
  serializeFleetSnapshot,
} from "../../server/src/fleet-publisher.ts";
import { syntheticFleet, syntheticInventory } from "./fleet-observations.ts";

NodeRuntime.runMain(
  Effect.gen(function* () {
    const [filename, state] = process.argv.slice(2);
    if (filename === undefined || (state !== "fresh" && state !== "expired")) {
      return yield* Effect.fail(
        "Expected an output filename and the fixture state."
      );
    }
    const now = yield* Clock.currentTimeMillis;
    const expired = state === "expired";
    const observedAt = now - (expired ? 901_000 : 0);
    const observations = syntheticFleet(observedAt);
    const snapshot = projectFleetSnapshot(
      expired ? { ...observations, leases: [] } : observations,
      expired ? undefined : syntheticInventory,
      observedAt
    );
    yield* writePublishedFleetSnapshot(
      filename,
      serializeFleetSnapshot(snapshot, observedAt)
    );
  })
);
