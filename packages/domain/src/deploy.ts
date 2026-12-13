import { Schema } from "effect";

// The verdict of one deploy attempt. The console branches on this closed set
// instead of a raw workflow conclusion or Job exit code: GitHub also reports
// neutral, skipped and stale, and a Job reports a number, none of which say
// whether a rollout landed.
export const DeployOutcome = Schema.Literals([
  "cancelled",
  "failed",
  "running",
  "succeeded",
]);
export type DeployOutcome = typeof DeployOutcome.Type;

// A deploy is pinned to an exact commit. The short SHA the pages print is
// derived for display; storing it here would let two commits share a history
// key, so only the full lowercase object id decodes.
const Commit = Schema.String.check(Schema.isPattern(/^[0-9a-f]{40}$/u));

// The images a deploy published, each named by reference because a tag can
// move after the pass and the record has to state exactly what ran. The list
// is empty when the commit rebuilt no image (a docs or CI-only change): the
// deploy still rolled that commit out, so an empty list is a real reading,
// not a missing one.
const DeployImages = Schema.Array(Schema.NonEmptyString);

// One deploy as the history list and detail page read it. A deployer pass and
// a CI workflow run project into this same shape, so neither page has to know
// which source answered.
export const DeployRecord = Schema.Struct({
  commit: Commit,
  // Whole seconds between the pass starting and its rollout completing.
  // Absent while the deploy is still running: it has no final duration yet,
  // and zero would claim it finished instantly.
  durationSeconds: Schema.optionalKey(Schema.Natural),
  images: DeployImages,
  outcome: DeployOutcome,
  // ISO 8601, as the source reports it; the list sorts on it.
  startedAt: Schema.String,
});
export type DeployRecord = typeof DeployRecord.Type;
