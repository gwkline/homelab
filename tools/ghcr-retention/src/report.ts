import { Match } from "effect";

import type { PlanOutcome } from "./plan.ts";

// The script's console contract, kept so the workflow's log reads the same:
// one plan line per package, then one deleted line per package when the run
// actually deletes. A package without a latest tag is left alone and says so.
export const formatOutcomeLine = Match.typeTags<PlanOutcome, string>()({
  NoLatest: ({ packageName }) =>
    `${packageName}: no latest tag; leaving it alone`,
  Planned: ({ packageName, total, kept, remove }) =>
    `${packageName}: ${total} versions, keep ${kept}, delete ${remove.length}`,
});

export const formatDeletedLine = (packageName: string, count: number): string =>
  `${packageName}: deleted ${count}`;
