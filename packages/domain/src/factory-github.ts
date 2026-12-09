import { Schema } from "effect";

// The label set the factory writes to GitHub. Admission ("factory") is a
// human trust decision; the rest are the ledger's lifecycle transitions
// (ADR-003). Keeping them one closed set stops a consumer from matching on a
// mistyped label string.
export const FactoryLabel = Schema.Literals([
  "factory",
  "factory/cancelled",
  "factory/draft-pr",
  "factory/failed",
  "factory/in-progress",
  "factory/needs-review",
  "factory/queued",
  "factory/stuck",
]);
export type FactoryLabel = typeof FactoryLabel.Type;

// GitHub's author association on an issue, which the collector uses to decide
// that a label was applied by someone allowed to apply it.
export const FactoryAuthorAssociation = Schema.Literals([
  "COLLABORATOR",
  "CONTRIBUTOR",
  "FIRST_TIMER",
  "FIRST_TIME_CONTRIBUTOR",
  "MANNEQUIN",
  "MEMBER",
  "NONE",
  "OWNER",
]);
export type FactoryAuthorAssociation = typeof FactoryAuthorAssociation.Type;

export const FactoryIssueState = Schema.Literals(["closed", "open"]);
export type FactoryIssueState = typeof FactoryIssueState.Type;

// Issue numbers count up from one; zero or a fraction is not an issue the
// ledger can name, so it fails to decode instead of addressing something else.
const IssueNumber = Schema.Int.check(Schema.isGreaterThan(0));

// An issue as the factory ledger sees it. Labels stay free-form because an
// issue can carry labels from outside the factory (needs:cluster, triage and
// so on); FactoryLabel names only the labels the factory owns.
export const FactoryIssue = Schema.Struct({
  authorAssociation: FactoryAuthorAssociation,
  // True when the issue endpoint returned a pull request, which the ledger
  // must not treat as work to admit.
  isPullRequest: Schema.Boolean,
  labels: Schema.Array(Schema.String),
  number: IssueNumber,
  state: FactoryIssueState,
  title: Schema.String,
  // ISO 8601; the API omits it on some events, so absence stays absent.
  updatedAt: Schema.NullOr(Schema.String),
  url: Schema.String,
});
export type FactoryIssue = typeof FactoryIssue.Type;

// GitHub reports a check run's progress separately from its verdict. The
// conclusion is null until the run completes, which is why the rollup below
// can call an unfinished run pending rather than red or green.
export const FactoryCheckStatus = Schema.Literals([
  "completed",
  "in_progress",
  "pending",
  "queued",
  "requested",
  "waiting",
]);
export type FactoryCheckStatus = typeof FactoryCheckStatus.Type;

export const FactoryCheckConclusion = Schema.Literals([
  "action_required",
  "cancelled",
  "failure",
  "neutral",
  "skipped",
  "stale",
  "startup_failure",
  "success",
  "timed_out",
]);
export type FactoryCheckConclusion = typeof FactoryCheckConclusion.Type;

// The four verdicts classify_checks can reach (apps/factory/lib/factory.sh).
// An empty or unreadable run list is pending, never green.
export const FactoryCheckVerdict = Schema.Literals([
  "green",
  "pending",
  "red",
  "unknown",
]);
export type FactoryCheckVerdict = typeof FactoryCheckVerdict.Type;

export const FactoryCheck = Schema.Struct({
  conclusion: Schema.NullOr(FactoryCheckConclusion),
  name: Schema.String,
  status: FactoryCheckStatus,
  url: Schema.NullOr(Schema.String),
});
export type FactoryCheck = typeof FactoryCheck.Type;

// One commit's checks: the runs the detail page lists and the verdict the
// list page badges. Both travel together so the two views cannot disagree.
export const FactoryChecks = Schema.Struct({
  runs: Schema.Array(FactoryCheck),
  verdict: FactoryCheckVerdict,
});
export type FactoryChecks = typeof FactoryChecks.Type;

export const FactoryPullRequestState = Schema.Literals([
  "closed",
  "merged",
  "open",
]);
export type FactoryPullRequestState = typeof FactoryPullRequestState.Type;

// GitHub reports APPROVED, CHANGES_REQUESTED or REVIEW_REQUIRED once reviews
// exist; PENDING is the absence of a decision, which the panel already shows.
export const FactoryReviewDecision = Schema.Literals([
  "APPROVED",
  "CHANGES_REQUESTED",
  "PENDING",
  "REVIEW_REQUIRED",
]);
export type FactoryReviewDecision = typeof FactoryReviewDecision.Type;

// A pull request the factory opened. headSha is the identity markers and
// checks are pinned to, so a repair can never be confused with a later push.
export const FactoryPullRequest = Schema.Struct({
  checks: FactoryChecks,
  headRef: Schema.String,
  headSha: Schema.String,
  isDraft: Schema.Boolean,
  labels: Schema.Array(Schema.String),
  linkedIssue: Schema.NullOr(IssueNumber),
  number: IssueNumber,
  reviewDecision: FactoryReviewDecision,
  state: FactoryPullRequestState,
  title: Schema.String,
  url: Schema.String,
});
export type FactoryPullRequest = typeof FactoryPullRequest.Type;

// Statuses the orchestrator writes into the run marker (update_status in
// apps/factory/orchestrator/run.sh); a run's label and its marker must agree.
export const FactoryMarkerStatus = Schema.Literals([
  "cannot attempt",
  "failed",
  "not published",
  "published",
  "publishing",
  "retrying",
  "running",
]);
export type FactoryMarkerStatus = typeof FactoryMarkerStatus.Type;

// The Workflow row pins what produced the run: profile, template version and
// worker image, so an outcome can be attributed to an exact workflow build.
export const FactoryWorkflow = Schema.Struct({
  image: Schema.String,
  profile: Schema.String,
  version: Schema.String,
});
export type FactoryWorkflow = typeof FactoryWorkflow.Type;

// One run marker comment, parsed into the fields the console reads. The
// marker id is (issue, startedAt), which is what makes a Run unique across
// retries; everything optional is absent in the comment rather than defaulted.
export const FactoryRunMarker = Schema.Struct({
  issue: IssueNumber,
  logTail: Schema.NullOr(Schema.String),
  model: Schema.NullOr(Schema.String),
  prUrl: Schema.NullOr(Schema.String),
  profile: Schema.String,
  report: Schema.NullOr(Schema.String),
  requestedBy: Schema.NullOr(Schema.String),
  startedAt: Schema.String,
  status: FactoryMarkerStatus,
  updatedAt: Schema.NullOr(Schema.String),
  workflow: FactoryWorkflow,
});
export type FactoryRunMarker = typeof FactoryRunMarker.Type;
