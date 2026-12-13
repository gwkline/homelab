// The wire schemas of the pull-request endpoints: every enumerated
// field a literal, every shape decoded at the boundary. Split from
// pulls.ts so each file stays under the repo's file budget.
import { Schema } from "effect";

// GitHub numbers pull requests and review/check ids from one; zero would
// address nothing, so it fails to decode instead of quietly naming another
// resource.
const PositiveInt = Schema.Int.check(Schema.isGreaterThan(0));

const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

const PullRequestRef = Schema.Struct({
  ref: Schema.String,
  sha: Schema.String,
});

const PullRequestUser = Schema.Struct({
  login: Schema.String,
});

const PullRequestLabel = Schema.Struct({
  name: Schema.String,
});

// A pull request as the list and detail endpoints return it. `merged_at`
// is GitHub's only truthful merge signal: `state` closes both merged and
// abandoned pull requests, so a consumer that needs the difference reads
// the timestamp, never the state alone.
export const GitHubPullRequest = Schema.Struct({
  base: PullRequestRef,
  created_at: Schema.String,
  draft: Schema.Boolean,
  head: PullRequestRef,
  html_url: Schema.String,
  labels: Schema.Array(PullRequestLabel),
  merge_commit_sha: Schema.NullOr(Schema.String),
  merged_at: Schema.NullOr(Schema.String),
  number: PositiveInt,
  state: Schema.Literals(["closed", "open"]),
  title: Schema.String,
  updated_at: Schema.String,
  user: Schema.NullOr(PullRequestUser),
});
export type GitHubPullRequest = typeof GitHubPullRequest.Type;

// The files endpoint is how the reviewer proves a patch stays out of the
// merge-gate paths; `previous_filename` is present only for a rename.
export const GitHubPullRequestFileStatus = Schema.Literals([
  "added",
  "changed",
  "copied",
  "modified",
  "removed",
  "renamed",
  "unchanged",
]);
export type GitHubPullRequestFileStatus =
  typeof GitHubPullRequestFileStatus.Type;

export const GitHubPullRequestFile = Schema.Struct({
  additions: Count,
  changes: Count,
  deletions: Count,
  filename: Schema.NonEmptyString,
  previous_filename: Schema.optionalKey(Schema.NonEmptyString),
  status: GitHubPullRequestFileStatus,
});
export type GitHubPullRequestFile = typeof GitHubPullRequestFile.Type;

// GitHub reports a review's progress as a state; a dismissed review stays
// in the list, so a consumer counting approvals must count only APPROVED.
export const GitHubReviewState = Schema.Literals([
  "APPROVED",
  "CHANGES_REQUESTED",
  "COMMENTED",
  "DISMISSED",
  "PENDING",
]);
export type GitHubReviewState = typeof GitHubReviewState.Type;

// The event a write sends is a different closed set from the state a read
// returns: GitHub never accepts DISMISSED or PENDING from a reviewer.
export const GitHubReviewEvent = Schema.Literals([
  "APPROVE",
  "COMMENT",
  "REQUEST_CHANGES",
]);
export type GitHubReviewEvent = typeof GitHubReviewEvent.Type;

export const GitHubPullRequestReview = Schema.Struct({
  body: Schema.NullOr(Schema.String),
  html_url: Schema.String,
  id: PositiveInt,
  state: GitHubReviewState,
  submitted_at: Schema.NullOr(Schema.String),
  user: Schema.NullOr(PullRequestUser),
});
export type GitHubPullRequestReview = typeof GitHubPullRequestReview.Type;

export const GitHubRequestedReviewers = Schema.Struct({
  teams: Schema.Array(
    Schema.Struct({
      slug: Schema.String,
    })
  ),
  users: Schema.Array(PullRequestUser),
});
export type GitHubRequestedReviewers = typeof GitHubRequestedReviewers.Type;

// A check run has a status and, only once completed, a conclusion. Null is
// the honest answer for a run GitHub has not finished, which is why the
// verdict is pending rather than red or green.
export const GitHubCheckRunStatus = Schema.Literals([
  "completed",
  "in_progress",
  "pending",
  "queued",
  "requested",
  "waiting",
]);
export type GitHubCheckRunStatus = typeof GitHubCheckRunStatus.Type;

export const GitHubCheckRunConclusion = Schema.Literals([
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
export type GitHubCheckRunConclusion = typeof GitHubCheckRunConclusion.Type;

export const GitHubCheckRun = Schema.Struct({
  completed_at: Schema.NullOr(Schema.String),
  conclusion: Schema.NullOr(GitHubCheckRunConclusion),
  html_url: Schema.NullOr(Schema.String),
  id: PositiveInt,
  name: Schema.String,
  started_at: Schema.NullOr(Schema.String),
  status: GitHubCheckRunStatus,
});
export type GitHubCheckRun = typeof GitHubCheckRun.Type;

export const GitHubCheckRunsPage = Schema.Struct({
  check_runs: Schema.Array(GitHubCheckRun),
  total_count: Count,
});
export type GitHubCheckRunsPage = typeof GitHubCheckRunsPage.Type;

export const GitHubCheckRunFilter = Schema.Literals(["all", "latest"]);
export type GitHubCheckRunFilter = typeof GitHubCheckRunFilter.Type;

export const GitHubPullRequestListState = Schema.Literals([
  "all",
  "closed",
  "open",
]);
export type GitHubPullRequestListState = typeof GitHubPullRequestListState.Type;

export const GitHubPullRequestSort = Schema.Literals([
  "created",
  "long-running",
  "popularity",
  "updated",
]);
export type GitHubPullRequestSort = typeof GitHubPullRequestSort.Type;

export const GitHubSortDirection = Schema.Literals(["asc", "desc"]);
export type GitHubSortDirection = typeof GitHubSortDirection.Type;

export const GitHubMergeMethod = Schema.Literals(["merge", "rebase", "squash"]);
export type GitHubMergeMethod = typeof GitHubMergeMethod.Type;

// GitHub answers a merge request with a verdict, not just a status: a
// refused merge is a 200 whose `merged` is false, so the caller decides
// how to surface it rather than the client inventing an error.
export const GitHubMergeResult = Schema.Struct({
  merged: Schema.Boolean,
  message: Schema.String,
  sha: Schema.NullOr(Schema.String),
});
export type GitHubMergeResult = typeof GitHubMergeResult.Type;
