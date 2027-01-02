import { NodeRuntime } from "@effect/platform-node";
import type { MachineFleetSnapshot } from "@homelab/domain/machine-fleet";
import { Clock, DateTime, Effect } from "effect";

import { writePublishedFleetSnapshot } from "../../server/src/fleet-publication.ts";
import {
  projectFleetSnapshot,
  serializeFleetSnapshot,
} from "../../server/src/fleet-publisher.ts";
import { syntheticFleet, syntheticInventory } from "./fleet-observations.ts";

// The publisher never reports a retained quorum, so the disconnect journeys
// state one for every machine the fixture console watches.
const retainingQuorum = (
  snapshot: MachineFleetSnapshot
): MachineFleetSnapshot => {
  const template = snapshot.hosts.find(({ id }) => id === "agent-1");
  if (template === undefined) {
    return snapshot;
  }
  const hosts = ["agent-1", "agent-2", "agent-3", "build-1", "server"].map(
    (id) => ({
      ...template,
      id,
      offlineImpact: {
        ...template.offlineImpact,
        capacityBlockers: [],
        confirmedSurvivors: [
          {
            kind: "workload" as const,
            name: "mirror",
            reason: "A ready replica runs elsewhere.",
          },
        ],
        dependentRoutes: [],
        maintenanceBlockers: [],
        quorumImpact: {
          status: "safe" as const,
          summary: "Quorum retained in this assessment",
          votingServersRemaining: 2,
          votingServersTotal: 3,
        },
        singleHostOrPinnedOutages: [],
        unknowns: [],
      },
    })
  );
  return { ...snapshot, hosts };
};

// Only a partial publisher leaves an assessment older than its snapshot, so this
// skips the serializer, which would evaluate it before the console does.
const lapsing = (
  snapshot: MachineFleetSnapshot,
  assessedAt: number,
  status: "safe" | "single-server-risk" | "quorum-loss"
) =>
  JSON.stringify({
    ...snapshot,
    hosts: snapshot.hosts.map((host) =>
      host.id === "agent-3"
        ? {
            ...host,
            offlineImpact: {
              ...host.offlineImpact,
              assessedAt: DateTime.formatIso(DateTime.makeUnsafe(assessedAt)),
              quorumImpact: { ...host.offlineImpact.quorumImpact, status },
            },
          }
        : host
    ),
  });

NodeRuntime.runMain(
  Effect.gen(function* () {
    const [filename, state] = process.argv.slice(2);
    if (
      filename === undefined ||
      ![
        "fresh",
        "expired",
        "lapsed",
        "lapsed-quorum-loss",
        "lapsed-single-server-risk",
        "retained",
      ].includes(state ?? "")
    ) {
      return yield* Effect.fail(
        "Expected an output filename and the fixture state."
      );
    }
    const now = yield* Clock.currentTimeMillis;
    const lapsedStatus = (
      {
        lapsed: "safe",
        "lapsed-quorum-loss": "quorum-loss",
        "lapsed-single-server-risk": "single-server-risk",
      } as const
    )[state ?? ""];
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
      lapsedStatus === undefined
        ? serializeFleetSnapshot(
            state === "retained" ? retainingQuorum(snapshot) : snapshot,
            observedAt
          )
        : lapsing(retainingQuorum(snapshot), now - 901_000, lapsedStatus)
    );
  })
);
