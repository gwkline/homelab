import { Context, Effect, Layer, Schema } from "effect";

import type { GitHubError } from "./client/errors.ts";
import { githubError } from "./client/errors.ts";
import type {
  GitHubClientService,
  GitHubList,
  GitHubListRequest,
  GitHubMethod,
  GitHubRequest,
  GitHubResponse,
} from "./client/github.ts";
import { GitHub } from "./client/github.ts";
// Issue numbers count from one; zero or a fraction names no issue.
const IssueNumber = Schema.Int.check(Schema.isGreaterThan(0));
const CommentId = Schema.Int.check(Schema.isGreaterThan(0));
export const IssueState = Schema.Literals(["closed", "open"]);
export type IssueState = typeof IssueState.Type;

// "all" is a listing filter, never a state an issue itself carries.
export const IssueListState = Schema.Literals([...IssueState.literals, "all"]);
export type IssueListState = typeof IssueListState.Type;
// An unknown association fails instead of reading as a collaborator.
export const IssueAuthorAssociation = Schema.Literals([
  "COLLABORATOR",
  "CONTRIBUTOR",
  "FIRST_TIMER",
  "FIRST_TIME_CONTRIBUTOR",
  "MANNEQUIN",
  "MEMBER",
  "NONE",
  "OWNER",
]);
export type IssueAuthorAssociation = typeof IssueAuthorAssociation.Type;

// Labels are `{name}` objects or bare strings, so both shapes decode.
const LabelJson = Schema.Union([
  Schema.String,
  Schema.Struct({ name: Schema.String }),
]);
type LabelJson = typeof LabelJson.Type;
// `pull_request` is present only when this is really a pull request.
const IssueJson = Schema.Struct({
  author_association: Schema.optionalKey(IssueAuthorAssociation),
  html_url: Schema.String,
  labels: Schema.Array(LabelJson),
  number: IssueNumber,
  pull_request: Schema.optionalKey(Schema.Unknown),
  state: IssueState,
  title: Schema.String,
  updated_at: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
type IssueJson = typeof IssueJson.Type;
const CommentJson = Schema.Struct({
  body: Schema.NullOr(Schema.String),
  created_at: Schema.String,
  html_url: Schema.String,
  id: CommentId,
  updated_at: Schema.optionalKey(Schema.NullOr(Schema.String)),
  user: Schema.optionalKey(
    Schema.NullOr(Schema.Struct({ login: Schema.String }))
  ),
});
type CommentJson = typeof CommentJson.Type;
// The listing also returns pull requests; the flag lets callers skip them.
export interface GitHubIssue {
  readonly authorAssociation: IssueAuthorAssociation;
  readonly isPullRequest: boolean;
  readonly labels: readonly string[];
  readonly number: number;
  readonly state: IssueState;
  readonly title: string;
  readonly updatedAt: string | null;
  readonly url: string;
}

export interface GitHubComment {
  readonly author: string | null;
  readonly body: string | null;
  readonly createdAt: string;
  readonly id: number;
  readonly updatedAt: string | null;
  readonly url: string;
}
export type IssueList = GitHubList<GitHubIssue>;
export type CommentList = GitHubList<GitHubComment>;

export type ListOptions = Pick<GitHubListRequest, "etag" | "maxPages">;

export interface ListIssuesOptions extends ListOptions {
  readonly since?: string;
  readonly state?: IssueListState;
}
export class GitHubIssues extends Context.Service<
  GitHubIssues,
  GitHubIssuesService
>()("homelab/GitHubIssues") {}

const toLabel = (raw: LabelJson): string =>
  typeof raw === "string" ? raw : raw.name;

// A missing association reads as an outsider, never as a member.
const toIssue = (raw: IssueJson): GitHubIssue => ({
  authorAssociation: raw.author_association ?? "NONE",
  isPullRequest: raw.pull_request !== undefined && raw.pull_request !== null,
  labels: raw.labels.map(toLabel),
  number: raw.number,
  state: raw.state,
  title: raw.title,
  updatedAt: raw.updated_at ?? null,
  url: raw.html_url,
});

const toComment = (raw: CommentJson): GitHubComment => ({
  author: raw.user?.login ?? null,
  body: raw.body,
  createdAt: raw.created_at,
  id: raw.id,
  updatedAt: raw.updated_at ?? null,
  url: raw.html_url,
});

// A duplicate keeps the newer ISO 8601 timestamp; null is oldest.
const dedupe = (issues: readonly GitHubIssue[]): readonly GitHubIssue[] => {
  const byNumber = new Map<number, GitHubIssue>();
  for (const issue of issues) {
    const old = byNumber.get(issue.number);
    const keep =
      old === undefined ||
      (old.updatedAt !== null &&
        (issue.updatedAt === null || old.updatedAt >= issue.updatedAt))
        ? (old ?? issue)
        : issue;
    byNumber.set(issue.number, keep);
  }
  return [...byNumber.values()];
};

const issuePath = (repo: string, issue: number): string =>
  `/repos/${repo}/issues/${issue}`;

const nonEmptyBody = <A>(
  response: GitHubResponse<A>
): Effect.Effect<A, GitHubError> =>
  response.body === null
    ? Effect.fail(githubError("decode", "GitHub API returned an empty answer"))
    : Effect.succeed(response.body);

// Cache only when the caller supplies a validator; null forbids it.
const listRequest = (
  path: string,
  query: Readonly<Record<string, string>>,
  options: ListOptions
): GitHubListRequest => ({
  ...(options.etag === undefined ? {} : { etag: options.etag }),
  ...(options.maxPages === undefined ? {} : { maxPages: options.maxPages }),
  method: "GET",
  path,
  query,
});

const listed = <S extends Schema.Codec<unknown, unknown, never, never>, B>(
  github: GitHubClientService,
  request: GitHubListRequest,
  schema: S,
  map: (item: S["Type"]) => B
): Effect.Effect<GitHubList<B>, GitHubError> =>
  github.list(request, schema).pipe(
    Effect.map((result) => ({
      etag: result.etag,
      items: result.items.map(map),
      notModified: result.notModified,
      pages: result.pages,
    }))
  );

const itemRequest = (
  method: GitHubMethod,
  path: string,
  body?: unknown
): GitHubRequest => ({
  method,
  path,
  ...(body === undefined ? {} : { body }),
});

const labelsOf = (
  github: GitHubClientService,
  request: GitHubRequest
): Effect.Effect<readonly string[], GitHubError> =>
  github.request(request, Schema.Array(LabelJson)).pipe(
    Effect.flatMap(nonEmptyBody),
    Effect.map((labels) => labels.map(toLabel))
  );

const make = (github: GitHubClientService) => {
  const listIssues = (
    repo: string,
    options: ListIssuesOptions = {}
  ): Effect.Effect<IssueList, GitHubError> =>
    listed(
      github,
      listRequest(
        `/repos/${repo}/issues`,
        {
          direction: "desc",
          per_page: "100",
          sort: "updated",
          state: options.state ?? "open",
          ...(options.since === undefined ? {} : { since: options.since }),
        },
        options
      ),
      IssueJson,
      toIssue
    ).pipe(
      Effect.map((result) => ({ ...result, items: dedupe(result.items) }))
    );

  const listComments = (
    repo: string,
    issue: number,
    options: ListOptions = {}
  ): Effect.Effect<CommentList, GitHubError> =>
    listed(
      github,
      listRequest(
        `${issuePath(repo, issue)}/comments`,
        { per_page: "100" },
        options
      ),
      CommentJson,
      toComment
    );

  return {
    addLabels: (repo: string, issue: number, labels: readonly string[]) =>
      labelsOf(
        github,
        itemRequest("POST", `${issuePath(repo, issue)}/labels`, { labels })
      ),
    createComment: (repo: string, issue: number, body: string) =>
      github
        .request(
          itemRequest("POST", `${issuePath(repo, issue)}/comments`, { body }),
          CommentJson
        )
        .pipe(Effect.flatMap(nonEmptyBody), Effect.map(toComment)),
    getIssue: (repo: string, issue: number) =>
      github
        .request(itemRequest("GET", issuePath(repo, issue)), IssueJson)
        .pipe(Effect.flatMap(nonEmptyBody), Effect.map(toIssue)),
    listComments,
    listIssues,
    removeLabel: (repo: string, issue: number, label: string) =>
      labelsOf(
        github,
        itemRequest(
          "DELETE",
          `${issuePath(repo, issue)}/labels/${encodeURIComponent(label)}`
        )
      ),
    updateComment: (repo: string, comment: number, body: string) =>
      github
        .request(
          itemRequest("PATCH", `/repos/${repo}/issues/comments/${comment}`, {
            body,
          }),
          CommentJson
        )
        .pipe(Effect.flatMap(nonEmptyBody), Effect.map(toComment)),
  };
};

export type GitHubIssuesService = ReturnType<typeof make>;

export const GitHubIssuesLive = Layer.effect(
  GitHubIssues,
  Effect.map(GitHub, (github) => GitHubIssues.of(make(github)))
);

// Unscripted test calls fail with a typed http error, not a network.
const notScripted = (method: string) => (): Effect.Effect<never, GitHubError> =>
  Effect.fail(githubError("http", `${method} is not scripted`));

export const GitHubIssuesFake = (
  handlers: Partial<GitHubIssuesService>
): Layer.Layer<GitHubIssues> =>
  Layer.succeed(GitHubIssues)(
    GitHubIssues.of({
      addLabels: handlers.addLabels ?? notScripted("addLabels"),
      createComment: handlers.createComment ?? notScripted("createComment"),
      getIssue: handlers.getIssue ?? notScripted("getIssue"),
      listComments: handlers.listComments ?? notScripted("listComments"),
      listIssues: handlers.listIssues ?? notScripted("listIssues"),
      removeLabel: handlers.removeLabel ?? notScripted("removeLabel"),
      updateComment: handlers.updateComment ?? notScripted("updateComment"),
    })
  );
