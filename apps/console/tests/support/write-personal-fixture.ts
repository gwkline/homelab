import { writeFileSync } from "node:fs";

import { NodeRuntime } from "@effect/platform-node";
import { Clock, DateTime, Effect, Schema } from "effect";

import { emptyOverviewEvidence } from "../../server/src/overview-evidence-rpc.ts";
import {
  collectPersonalFleet,
  collectPersonalOverview,
} from "../../server/src/personal-publisher.ts";
import { personalInput } from "./personal-input.ts";

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const publish = Effect.fnUntraced(function* (
  fleet: string,
  overview: string,
  tag: "legacy" | "personal"
) {
  const now = yield* Clock.currentTimeMillis;
  const at = DateTime.formatIso(DateTime.makeUnsafe(now));
  const input = personalInput(at, "t3code");
  const [snapshot, evidence] =
    tag === "personal"
      ? [
          yield* collectPersonalFleet(input),
          yield* collectPersonalOverview(input),
        ]
      : [
          {
            generatedAt: at,
            hosts: [],
            maxAgeSeconds: 900,
            schemaVersion: "1",
          },
          emptyOverviewEvidence(at),
        ];
  writeFileSync(fleet, encodeJson(snapshot));
  writeFileSync(overview, encodeJson(evidence));
});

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
    yield* publish(fleet, overview, tag);
  })
);
