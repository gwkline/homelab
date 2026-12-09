import { Effect } from "effect";

// Pull-request endpoints: list, detail, files, reviews, reviewers,
// check runs, and merge, on the GitHub client base. All failures stay
// typed as the client's GitHubError kinds.
import type { GitHubError } from "./client/errors.ts";
import { GitHub } from "./client/github.ts";
import type { GitHubList, GitHubResponse } from "./client/github.ts";
import type {
  GitHubCheckRunFilter,
  GitHubMergeMethod,
  GitHubPullRequestListState,
  GitHubPullRequestSort,
  GitHubReviewEvent,
  GitHubSortDirection,
} from "./pulls-schema.ts";
import {
  GitHubCheckRunsPage,
  GitHubMergeResult,
  GitHubPullRequest,
  GitHubPullRequestFile,
  GitHubPullRequestReview,
  GitHubRequestedReviewers,
} from "./pulls-schema.ts";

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
