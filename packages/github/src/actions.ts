import { Effect, Schema } from "effect";

import type { GitHubError } from "./client/errors.ts";
import { githubError } from "./client/errors.ts";
import type {
  GitHubClientService,
  GitHubList,
  GitHubListRequest,
  GitHubResponse,
} from "./client/github.ts";
import { DEFAULT_MAX_PAGES, GitHub } from "./client/github.ts";
import { etagField } from "./client/http.ts";

// Responses keep GitHub's wire names: this is the faithful endpoint layer,
// and turning a run into a console view is the consumer's job.

const PositiveInt = Schema.Int.check(Schema.isGreaterThan(0));
const NonNegativeInt = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const PageSize = Schema.Int.check(
  Schema.isBetween({ maximum: 100, minimum: 1 })
);
const RepositorySlug = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*$/u)
);
const WorkflowIdentifier = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._-]*$/u)
);

// GitHub reports a run's progress separately from its verdict. A run that
// is not complete has no conclusion, so null stays null instead of becoming
// a red or green guess.
export const WorkflowRunStatus = Schema.Literals([
  "completed",
  "in_progress",
  "pending",
  "queued",
  "requested",
  "waiting",
]);
export type WorkflowRunStatus = typeof WorkflowRunStatus.Type;

export const WorkflowRunConclusion = Schema.Literals([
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
export type WorkflowRunConclusion = typeof WorkflowRunConclusion.Type;

// The runs endpoint's status filter accepts either a live status or a
// conclusion, which is why the two closed sets are joined here.
export const WorkflowRunFilter = Schema.Literals([
  ...WorkflowRunStatus.literals,
  ...WorkflowRunConclusion.literals,
]);
export type WorkflowRunFilter = typeof WorkflowRunFilter.Type;

export const WorkflowRun = Schema.Struct({
  conclusion: Schema.NullOr(WorkflowRunConclusion),
  created_at: Schema.String,
  display_title: Schema.String,
  // GitHub adds event names over time, so this one stays an open string.
  event: Schema.String,
  head_branch: Schema.NullOr(Schema.String),
  head_sha: Schema.String,
  html_url: Schema.String,
  id: PositiveInt,
  name: Schema.NullOr(Schema.String),
  path: Schema.String,
  run_attempt: PositiveInt,
  run_number: PositiveInt,
  status: WorkflowRunStatus,
  updated_at: Schema.String,
  workflow_id: PositiveInt,
});
export type WorkflowRun = typeof WorkflowRun.Type;

const WorkflowRunsPage = Schema.Struct({
  total_count: NonNegativeInt,
  workflow_runs: Schema.Array(WorkflowRun),
});

export interface WorkflowRunsQuery {
  readonly branch?: string;
  readonly etag?: string | null;
  readonly event?: string;
  readonly maxPages?: number;
  readonly perPage?: number;
  readonly repository: string;
  readonly status?: WorkflowRunFilter;
  readonly workflow?: string;
}

export interface WorkflowRunQuery {
  readonly repository: string;
  readonly runId: number;
}

const DEFAULT_PER_PAGE = 100;

const decodeInput = <S extends Schema.Codec<unknown, unknown, never, never>>(
  schema: S,
  value: unknown,
  message: string
): Effect.Effect<S["Type"], GitHubError> =>
  Schema.decodeUnknownEffect(schema)(value).pipe(
    Effect.mapError(() => githubError("config", message))
  );

const perPageOf = (
  requested: number | undefined
): Effect.Effect<number, GitHubError> =>
  requested === undefined
    ? Effect.succeed(DEFAULT_PER_PAGE)
    : decodeInput(
        PageSize,
        requested,
        "the page size must be between 1 and 100"
      );

const queryOf = (
  perPage: number,
  extra: Readonly<Record<string, string | undefined>>
): Record<string, string> => {
  const query: Record<string, string> = { per_page: String(perPage) };
  for (const [key, value] of Object.entries(extra)) {
    if (value !== undefined) {
      query[key] = value;
    }
  }
  return query;
};

const runsPath = (repository: string, workflow: string | undefined): string =>
  workflow === undefined
    ? `/repos/${repository}/actions/runs`
    : `/repos/${repository}/actions/workflows/${encodeURIComponent(workflow)}/runs`;

// The runs endpoint wraps its array in a page object, so the client's
// array-shaped list cannot decode it; this walks the same Link chain with
// the same cap and ETag rules.
const listPages = <S extends Schema.Codec<unknown, unknown, never, never>, A>(
  github: GitHubClientService,
  request: GitHubListRequest,
  pageSchema: S,
  itemsOf: (page: S["Type"]) => readonly A[]
): Effect.Effect<GitHubList<A>, GitHubError> =>
  Effect.gen(function* () {
    const maxPages = request.maxPages ?? DEFAULT_MAX_PAGES;
    const items: A[] = [];
    const { path: initialPath } = request;
    let path: string | null = initialPath;
    const { query: initialQuery } = request;
    let query = initialQuery;
    let etag: string | null = request.etag ?? null;
    let pages = 0;
    let first = true;
    while (path !== null && pages < maxPages) {
      const page: GitHubResponse<S["Type"]> = yield* github.request(
        {
          ...request,
          ...etagField(first, request.etag),
          path,
          ...(query === undefined ? {} : { query }),
        },
        pageSchema
      );
      if (page.notModified) {
        return { etag: page.etag, items: [], notModified: true, pages: 0 };
      }
      if (page.body === null) {
        return yield* githubError(
          "decode",
          "GitHub API returned an empty workflow page"
        );
      }
      if (first) {
        const { etag: firstEtag } = page;
        etag = firstEtag;
        first = false;
      }
      items.push(...itemsOf(page.body));
      pages += 1;
      const { nextPageUrl } = page;
      path = nextPageUrl;
      query = undefined;
    }
    return { etag, items, notModified: false, pages };
  });

export const listWorkflowRuns = (
  input: WorkflowRunsQuery
): Effect.Effect<GitHubList<WorkflowRun>, GitHubError, GitHub> =>
  Effect.gen(function* () {
    const github = yield* GitHub;
    const repository = yield* decodeInput(
      RepositorySlug,
      input.repository,
      "the repository must be owner/name"
    );
    const workflow =
      input.workflow === undefined
        ? undefined
        : yield* decodeInput(
            WorkflowIdentifier,
            input.workflow,
            "the workflow must be a file name or id"
          );
    const status =
      input.status === undefined
        ? undefined
        : yield* decodeInput(
            WorkflowRunFilter,
            input.status,
            "the run status is not one GitHub reports"
          );
    const perPage = yield* perPageOf(input.perPage);
    return yield* listPages(
      github,
      {
        method: "GET",
        path: runsPath(repository, workflow),
        query: queryOf(perPage, {
          branch: input.branch,
          event: input.event,
          status,
        }),
        ...(input.maxPages === undefined ? {} : { maxPages: input.maxPages }),
        ...(input.etag === undefined ? {} : { etag: input.etag }),
      },
      WorkflowRunsPage,
      (page) => page.workflow_runs
    );
  });

export const getWorkflowRun = (
  input: WorkflowRunQuery
): Effect.Effect<GitHubResponse<WorkflowRun>, GitHubError, GitHub> =>
  Effect.gen(function* () {
    const github = yield* GitHub;
    const repository = yield* decodeInput(
      RepositorySlug,
      input.repository,
      "the repository must be owner/name"
    );
    const runId = yield* decodeInput(
      PositiveInt,
      input.runId,
      "the run id must be a positive integer"
    );
    return yield* github.request(
      { method: "GET", path: `/repos/${repository}/actions/runs/${runId}` },
      WorkflowRun
    );
  });
