import { Effect } from "effect";

import { PersonalTrackerStore } from "../src/index.ts";
import type { EvidenceRef, PersonalScope } from "../src/index.ts";

export const owner = "fixture-owner";
export const manual: PersonalScope = { owner, source: "manual" };
export const now = "2028-03-15T16:00:00Z";
export const evidence: EvidenceRef = {
  id: "fixture-paper",
  label: "Synthetic record",
  recordedAt: now,
};
export const common = { title: "Synthetic item", evidenceRefs: [evidence] };

export const withStore = <A, E, R>(
  run: (store: PersonalTrackerStore["Service"]) => Effect.Effect<A, E, R>
) =>
  PersonalTrackerStore.pipe(
    Effect.flatMap(run),
    Effect.provide(PersonalTrackerStore.inMemory({ owner }))
  );
