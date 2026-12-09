import { Effect, Schema } from "effect";

import type { GitHubError } from "./client/errors.ts";
import type { GitHubList, GitHubResponse } from "./client/github.ts";
import { GitHub } from "./client/github.ts";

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

export interface GitHubPullRequestListQuery {
  readonly base?: string;
  readonly direction?: GitHubSortDirection;
  readonly head?: string;
  readonly perPage?: number;
  readonly sort?: GitHubPullRequestSort;
  readonly state?: GitHubPullRequestListState;
}

export interface GitHubMergePullRequestInput {
  readonly commitMessage?: string;
  readonly commitTitle?: string;
  readonly expectedHeadSha?: string;
  readonly mergeMethod?: GitHubMergeMethod;
}

export interface GitHubSubmitReviewInput {
  readonly body?: string;
  readonly event: GitHubReviewEvent;
}

export interface GitHubReviewerRequest {
  readonly reviewers: readonly string[];
  readonly teamReviewers?: readonly string[];
}

export interface GitHubCheckRunsOptions {
  readonly etag?: string | null;
  readonly filter?: GitHubCheckRunFilter;
  readonly perPage?: number;
}

const repositoryPath = (owner: string, repo: string): string =>
  `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;

const listQuery = (
  query: GitHubPullRequestListQuery
): Readonly<Record<string, string>> => {
  const entries: [string, string][] = [];
  if (query.state !== undefined) {
    entries.push(["state", query.state]);
  }
  if (query.head !== undefined) {
    entries.push(["head", query.head]);
  }
  if (query.base !== undefined) {
    entries.push(["base", query.base]);
  }
  if (query.sort !== undefined) {
    entries.push(["sort", query.sort]);
  }
  if (query.direction !== undefined) {
    entries.push(["direction", query.direction]);
  }
  if (query.perPage !== undefined) {
    entries.push(["per_page", String(query.perPage)]);
  }
  return Object.fromEntries(entries);
};

export const listPullRequests = (
  owner: string,
  repo: string,
  query: GitHubPullRequestListQuery = {}
): Effect.Effect<GitHubList<GitHubPullRequest>, GitHubError, GitHub> =>
  Effect.gen(function* () {
    const github = yield* GitHub;
    return yield* github.list(
      {
        method: "GET",
        path: `${repositoryPath(owner, repo)}/pulls`,
        query: listQuery(query),
      },
      GitHubPullRequest
    );
  });

export const getPullRequest = (
  owner: string,
  repo: string,
  number: number,
  etag?: string | null
): Effect.Effect<GitHubResponse<GitHubPullRequest>, GitHubError, GitHub> =>
  Effect.gen(function* () {
    const github = yield* GitHub;
    return yield* github.request(
      {
        ...(etag === undefined ? {} : { etag }),
        method: "GET",
        path: `${repositoryPath(owner, repo)}/pulls/${number}`,
      },
      GitHubPullRequest
    );
  });

export const listPullRequestFiles = (
  owner: string,
  repo: string,
  number: number
): Effect.Effect<GitHubList<GitHubPullRequestFile>, GitHubError, GitHub> =>
  Effect.gen(function* () {
    const github = yield* GitHub;
    return yield* github.list(
      {
        method: "GET",
        path: `${repositoryPath(owner, repo)}/pulls/${number}/files`,
      },
      GitHubPullRequestFile
    );
  });

export const listPullRequestReviews = (
  owner: string,
  repo: string,
  number: number
): Effect.Effect<GitHubList<GitHubPullRequestReview>, GitHubError, GitHub> =>
  Effect.gen(function* () {
    const github = yield* GitHub;
    return yield* github.list(
      {
        method: "GET",
        path: `${repositoryPath(owner, repo)}/pulls/${number}/reviews`,
      },
      GitHubPullRequestReview
    );
  });

export const getRequestedReviewers = (
  owner: string,
  repo: string,
  number: number,
  etag?: string | null
): Effect.Effect<
  GitHubResponse<GitHubRequestedReviewers>,
  GitHubError,
  GitHub
> =>
  Effect.gen(function* () {
    const github = yield* GitHub;
    return yield* github.request(
      {
        ...(etag === undefined ? {} : { etag }),
        method: "GET",
        path: `${repositoryPath(owner, repo)}/pulls/${number}/requested_reviewers`,
      },
      GitHubRequestedReviewers
    );
  });

export const requestReviewers = (
  owner: string,
  repo: string,
  number: number,
  request: GitHubReviewerRequest
): Effect.Effect<GitHubResponse<null>, GitHubError, GitHub> =>
  Effect.gen(function* () {
    const github = yield* GitHub;
    return yield* github.requestVoid({
      body: {
        reviewers: request.reviewers,
        ...(request.teamReviewers === undefined
          ? {}
          : { team_reviewers: request.teamReviewers }),
      },
      method: "POST",
      path: `${repositoryPath(owner, repo)}/pulls/${number}/requested_reviewers`,
    });
  });

export const submitReview = (
  owner: string,
  repo: string,
  number: number,
  review: GitHubSubmitReviewInput
): Effect.Effect<
  GitHubResponse<GitHubPullRequestReview>,
  GitHubError,
  GitHub
> =>
  Effect.gen(function* () {
    const github = yield* GitHub;
    return yield* github.request(
      {
        body: {
          event: review.event,
          ...(review.body === undefined ? {} : { body: review.body }),
        },
        method: "POST",
        path: `${repositoryPath(owner, repo)}/pulls/${number}/reviews`,
      },
      GitHubPullRequestReview
    );
  });

export const setPullRequestDraft = (
  owner: string,
  repo: string,
  number: number,
  draft: boolean
): Effect.Effect<GitHubResponse<GitHubPullRequest>, GitHubError, GitHub> =>
  Effect.gen(function* () {
    const github = yield* GitHub;
    return yield* github.request(
      {
        body: { draft },
        method: "PATCH",
        path: `${repositoryPath(owner, repo)}/pulls/${number}`,
      },
      GitHubPullRequest
    );
  });

export const getCheckRuns = (
  owner: string,
  repo: string,
  ref: string,
  options: GitHubCheckRunsOptions = {}
): Effect.Effect<GitHubResponse<GitHubCheckRunsPage>, GitHubError, GitHub> =>
  Effect.gen(function* () {
    const github = yield* GitHub;
    const query: Record<string, string> = {
      per_page: String(options.perPage ?? 100),
    };
    if (options.filter !== undefined) {
      query["filter"] = options.filter;
    }
    return yield* github.request(
      {
        ...(options.etag === undefined ? {} : { etag: options.etag }),
        method: "GET",
        path: `${repositoryPath(owner, repo)}/commits/${encodeURIComponent(ref)}/check-runs`,
        query,
      },
      GitHubCheckRunsPage
    );
  });

export const mergePullRequest = (
  owner: string,
  repo: string,
  number: number,
  input: GitHubMergePullRequestInput = {}
): Effect.Effect<GitHubResponse<GitHubMergeResult>, GitHubError, GitHub> =>
  Effect.gen(function* () {
    const github = yield* GitHub;
    return yield* github.request(
      {
        body: {
          ...(input.commitMessage === undefined
            ? {}
            : { commit_message: input.commitMessage }),
          ...(input.commitTitle === undefined
            ? {}
            : { commit_title: input.commitTitle }),
          ...(input.expectedHeadSha === undefined
            ? {}
            : { sha: input.expectedHeadSha }),
          ...(input.mergeMethod === undefined
            ? {}
            : { merge_method: input.mergeMethod }),
        },
        method: "PUT",
        path: `${repositoryPath(owner, repo)}/pulls/${number}/merge`,
      },
      GitHubMergeResult
    );
  });
