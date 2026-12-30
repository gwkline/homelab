import { writeFileSync } from "node:fs";

import { NodeRuntime } from "@effect/platform-node";
import { Clock, DateTime, Effect } from "effect";

import { emptyOverviewEvidence } from "../../server/src/overview-evidence-rpc.ts";

const publish = (
  fleet: string,
  overview: string,
  tag: "legacy" | "personal",
  at: string
) => {
  const coverage =
    tag === "personal"
      ? {
          coverage: {
            observedAt: at,
            scope: "personal",
            workloads: [
              {
                desired: 1,
                name: "hermes",
                namespace: "agents",
                observedAt: at,
                ready: 1,
                state: "ready",
              },
              {
                desired: null,
                name: "t3code",
                namespace: "agents",
                observedAt: null,
                ready: null,
                state: "unknown",
              },
            ],
          },
        }
      : {};
  writeFileSync(
    overview,
    JSON.stringify({ ...emptyOverviewEvidence(at), ...coverage })
  );
  writeFileSync(
    fleet,
    JSON.stringify({
      generatedAt: at,
      hosts: [],
      maxAgeSeconds: 900,
      schemaVersion: "1",
      ...coverage,
    })
  );
};

NodeRuntime.runMain(
  Effect.gen(function* () {
    const [fleet, overview, tag] = process.argv.slice(2);
    if (
      fleet === undefined ||
      overview === undefined ||
      (tag !== "legacy" && tag !== "personal")
    ) {
      return yield* Effect.fail(
        "Expected two output filenames and the fixture tag."
      );
    }
    const now = yield* Clock.currentTimeMillis;
    publish(fleet, overview, tag, DateTime.formatIso(DateTime.makeUnsafe(now)));
  })
);
