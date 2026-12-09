import { Schema } from "effect";

// A Run moves through this closed set of ledger states. The panel branches
// on these literals when it derives state from labels, so an unknown value
// is an issue rather than something the UI has to render as prose.
export const FactoryRunState = Schema.Literals([
  "queued",
  "running",
  "published",
  "needs-review",
  "failed",
  "cancelled",
]);
export type FactoryRunState = typeof FactoryRunState.Type;

// Profiles are admitted by name. Everything else about a profile lives in
// its ConfigMap, so the name is the whole surface a caller can choose.
export const FactoryRunProfileName = Schema.Literals(["code-pr", "security"]);
export type FactoryRunProfileName = typeof FactoryRunProfileName.Type;

// Issues are the ledger rows. The panel's contract bounds an issue to a
// positive integer, so zero, a fraction or an out-of-range value fails to
// decode instead of addressing some other issue.
const FactoryRunIssue = Schema.Int.check(
  Schema.isBetween({ maximum: 10_000_000, minimum: 1 })
);

// owner/name, the shape both the panel allowlist and the run marker use.
const FactoryRunRepository = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/u),
  Schema.isMaxLength(120)
);

// Profile and requester on the marker are recorded facts, not caller
// inputs: an older marker may name a profile this build no longer admits.
// The detail keeps them strings, while ProfileName stays closed for the
// profile itself.
const FactoryRunRecorded = Schema.NullOr(Schema.String);

// A Kubernetes ResourceList is an open set of resource names; keeping it a
// record matches how the API reports it and lets a profile gain a resource
// without this schema inventing one.
export const FactoryRunResourceList = Schema.Record(
  Schema.String,
  Schema.String
);
export type FactoryRunResourceList = typeof FactoryRunResourceList.Type;

// The container requests and limits a worker runs with.
export const FactoryRunResources = Schema.Struct({
  limits: FactoryRunResourceList,
  requests: FactoryRunResourceList,
});
export type FactoryRunResources = typeof FactoryRunResources.Type;

// A profile fixes the worker environment (image, service account, lifetime
// and resources); the orchestrator supplies only the run's own inputs. The
// capabilities vocabulary is open because a profile may provide a new one,
// while the profile name above stays a closed set.
export const FactoryRunProfile = Schema.Struct({
  activeDeadlineSeconds: Schema.Natural,
  backoffLimit: Schema.Natural,
  capabilities: Schema.Array(Schema.String),
  image: Schema.String,
  name: FactoryRunProfileName,
  priorityClassName: Schema.String,
  resources: FactoryRunResources,
  serviceAccount: Schema.String,
  ttlSecondsAfterFinished: Schema.Natural,
  workSizeLimit: Schema.String,
});
export type FactoryRunProfile = typeof FactoryRunProfile.Type;

// The one-line summary the profiles listing shows beside an admitted name.
export const FactoryRunProfileEntry = Schema.Struct({
  description: Schema.String,
  name: FactoryRunProfileName,
});
export type FactoryRunProfileEntry = typeof FactoryRunProfileEntry.Type;

// The repo and issue a ledger action addresses.
export const FactoryRunTarget = Schema.Struct({
  issue: FactoryRunIssue,
  repo: FactoryRunRepository,
});
export type FactoryRunTarget = typeof FactoryRunTarget.Type;

// A Run as the list presents it: enough to link and filter, no marker or
// Job detail. updatedAt is null when GitHub does not report it.
export const FactoryRunSummary = Schema.Struct({
  issue: FactoryRunIssue,
  state: FactoryRunState,
  title: Schema.String,
  updatedAt: Schema.NullOr(Schema.String),
  url: Schema.String,
});
export type FactoryRunSummary = typeof FactoryRunSummary.Type;

export const FactoryRunList = Schema.Struct({
  repo: FactoryRunRepository,
  runs: Schema.Array(FactoryRunSummary),
});
export type FactoryRunList = typeof FactoryRunList.Type;

// A worker Job projects to one of these four states; the detail page shows
// them without reading raw Job conditions.
export const FactoryRunJobStatus = Schema.Literals([
  "complete",
  "failed",
  "pending",
  "running",
]);
export type FactoryRunJobStatus = typeof FactoryRunJobStatus.Type;

export const FactoryRunJob = Schema.Struct({
  name: Schema.String,
  status: FactoryRunJobStatus,
});
export type FactoryRunJob = typeof FactoryRunJob.Type;

// Artifacts recorded on the run marker. Each is null until the ledger has
// the value, so absence never becomes an empty string the page renders.
export const FactoryRunArtifacts = Schema.Struct({
  logTail: Schema.NullOr(Schema.String),
  pr: Schema.NullOr(Schema.String),
  report: Schema.NullOr(Schema.String),
  runComment: Schema.NullOr(Schema.String),
});
export type FactoryRunArtifacts = typeof FactoryRunArtifacts.Type;

// A Run as the detail page presents it: the ledger state, the profile and
// requester recorded on the marker, and the Jobs currently serving it.
export const FactoryRun = Schema.Struct({
  artifacts: FactoryRunArtifacts,
  issue: FactoryRunIssue,
  jobs: Schema.Array(FactoryRunJob),
  profile: FactoryRunRecorded,
  repo: FactoryRunRepository,
  requestedBy: FactoryRunRecorded,
  state: FactoryRunState,
  title: Schema.String,
  url: Schema.String,
});
export type FactoryRun = typeof FactoryRun.Type;

// The operations that can move a Run. claim and publish/fail belong to the
// orchestrator, requeue covers both its automatic retry and a human one,
// request-review belongs to the reviewer, and cancel to a caller.
export const FactoryRunEvent = Schema.Literals([
  "cancel",
  "claim",
  "fail",
  "publish",
  "requeue",
  "request-review",
]);
export type FactoryRunEvent = typeof FactoryRunEvent.Type;

// One edge the ledger permits. Any (state, event) pair not listed is
// refused, so a Run never reaches a state its labels were not swapped to.
export const FactoryRunTransition = Schema.Struct({
  event: FactoryRunEvent,
  from: FactoryRunState,
  to: FactoryRunState,
});
export type FactoryRunTransition = typeof FactoryRunTransition.Type;

export const FactoryRunTransitions: readonly FactoryRunTransition[] = [
  { event: "cancel", from: "queued", to: "cancelled" },
  { event: "cancel", from: "running", to: "cancelled" },
  { event: "claim", from: "queued", to: "running" },
  { event: "fail", from: "running", to: "failed" },
  { event: "publish", from: "running", to: "published" },
  { event: "requeue", from: "cancelled", to: "queued" },
  { event: "requeue", from: "failed", to: "queued" },
  { event: "requeue", from: "running", to: "queued" },
  { event: "request-review", from: "published", to: "needs-review" },
];

// null means the ledger refuses the action in this state; the caller turns
// that into its own typed refusal instead of moving the Run anyway.
export const factoryRunNextState = (
  from: FactoryRunState,
  event: FactoryRunEvent
): FactoryRunState | null => {
  const found = FactoryRunTransitions.find(
    (transition) => transition.from === from && transition.event === event
  );
  return found?.to ?? null;
};
