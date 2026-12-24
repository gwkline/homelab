import { Console, Duration, Effect, Option, Schedule, Schema } from "effect";
import {
  Headers,
  HttpClient,
  HttpClientRequest,
  HttpClientResponse,
} from "effect/http";

import { GitHubError, githubError, isRetryable } from "./github-errors.ts";

export interface IssueRef {
  authorAssociation: string;
  isPullRequest: boolean;
  labels: string[];
  number: number;
  state: "open" | "closed";
  title: string;
  updatedAt: string;
}

export interface ListIssuesResult {
  /** The first page's validator, scoped to the original listing query. */
  etag: string | null;
  issues: IssueRef[];
  notModified: boolean;
  /** Number of pages fetched, or zero on a first-page 304. */
  pages: number;
}

export interface CollectorClient {
  addLabels: (
    repo: string,
    issueNumber: number,
    labels: string[]
  ) => Effect.Effect<void, GitHubError>;
  getIssue: (
    repo: string,
    issueNumber: number
  ) => Effect.Effect<IssueRef | null, GitHubError>;
  listOpenIssues: (
    repo: string,
    options?: { since?: string | null; etag?: string | null }
  ) => Effect.Effect<ListIssuesResult, GitHubError>;
}

export interface GitHubClientOptions {
  apiBase: string;
  backoffMs?: number;
  maxPages?: number;
  maxRetries?: number;
  maxWaitMs?: number;
  token: Effect.Effect<string, GitHubError>;
}

interface GitHubRequest {
  body?: unknown;
  method: "GET" | "POST";
  path: string;
  query?: Record<string, string>;
}

const headerValue = (
  response: HttpClientResponse.HttpClientResponse,
  name: string
): string | null => Option.getOrNull(Headers.get(response.headers, name));

const headerSeconds = (
  response: HttpClientResponse.HttpClientResponse,
  name: string
): number | undefined => {
  const value = headerValue(response, name);
  return value !== null && /^\d+$/u.test(value) ? Number(value) : undefined;
};

const classifyFailure = (response: HttpClientResponse.HttpClientResponse) => {
  const { status } = response;
  const retryAfterSeconds = headerSeconds(response, "retry-after");
  const retryAfter = headerValue(response, "retry-after");
  const retryAfterAtMillis =
    retryAfterSeconds === undefined && retryAfter !== null
      ? Date.parse(retryAfter)
      : Number.NaN;
  const primaryLimit =
    (status === 403 || status === 429) &&
    headerValue(response, "x-ratelimit-remaining") === "0";
  const rateLimitResetSeconds = primaryLimit
    ? headerSeconds(response, "x-ratelimit-reset")
    : undefined;
  const hints = {
    ...(rateLimitResetSeconds === undefined ? {} : { rateLimitResetSeconds }),
    ...(Number.isFinite(retryAfterAtMillis) ? { retryAfterAtMillis } : {}),
    ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
  };
  if (
    primaryLimit ||
    status === 429 ||
    (status === 403 &&
      (retryAfterSeconds !== undefined || Number.isFinite(retryAfterAtMillis)))
  ) {
    return new GitHubError({
      ...hints,
      kind: "rate-limit",
      message: `GitHub rate limit hit (HTTP ${status})`,
      status,
    });
  }
  if (status >= 500) {
    return new GitHubError({
      ...hints,
      kind: "server",
      message: `GitHub API server error (HTTP ${status})`,
      status,
    });
  }
  return githubError(
    status === 401 ? "auth" : "http",
    `GitHub API request failed (HTTP ${status})`,
    status
  );
};

export const nextPageUrl = (linkHeader: string | null): string | null => {
  if (linkHeader === null) {
    return null;
  }
  for (const part of linkHeader.split(",")) {
    const match = /^\s*<(?<url>[^>]+)>\s*;.*rel="next"/u.exec(part);
    if (match?.groups?.url !== undefined) {
      return match.groups.url;
    }
  }
  return null;
};

const urlForRequest = (
  apiBase: string,
  { path, query }: GitHubRequest
): string | null => {
  if (path.startsWith("/")) {
    const search = new URLSearchParams(query).toString();
    return `${apiBase}${path}${search === "" ? "" : `?${search}`}`;
  }
  const base = URL.parse(apiBase);
  const next = URL.parse(path);
  if (
    base === null ||
    next === null ||
    (next.protocol !== "https:" && next.protocol !== "http:") ||
    next.origin !== base.origin ||
    next.username !== "" ||
    next.password !== "" ||
    !next.pathname.startsWith(`${base.pathname.replace(/\/+$/u, "")}/`)
  ) {
    return null;
  }
  return next.href;
};

const Label = Schema.Union([
  Schema.String,
  Schema.Struct({ name: Schema.String }),
]);
const Issue = Schema.Struct({
  author_association: Schema.optionalKey(Schema.Unknown),
  labels: Schema.optionalKey(Schema.Unknown),
  number: Schema.Number,
  pull_request: Schema.optionalKey(Schema.Unknown),
  state: Schema.Literals(["open", "closed"]),
  title: Schema.String,
  updated_at: Schema.String,
});
const decodeIssue = Schema.decodeUnknownOption(Issue);
const decodeLabel = Schema.decodeUnknownOption(Label);
const decodeArray = Schema.decodeUnknownOption(Schema.Array(Schema.Unknown));

const asIssueRef = (raw: unknown): IssueRef | null =>
  Option.match(decodeIssue(raw), {
    onNone: () => null,
    onSome: (issue) => ({
      authorAssociation:
        typeof issue.author_association === "string"
          ? issue.author_association
          : "NONE",
      isPullRequest:
        issue.pull_request !== undefined && issue.pull_request !== null,
      labels: Option.getOrElse(decodeArray(issue.labels), () => []).flatMap(
        (label) =>
          Option.match(decodeLabel(label), {
            onNone: () => [],
            onSome: (value) => [typeof value === "string" ? value : value.name],
          })
      ),
      number: issue.number,
      state: issue.state,
      title: issue.title,
      updatedAt: issue.updated_at,
    }),
  });

const readJson = <S extends Schema.Codec<unknown, unknown, never, never>>(
  response: HttpClientResponse.HttpClientResponse,
  schema: S
): Effect.Effect<S["Type"], GitHubError> =>
  HttpClientResponse.schemaBodyJson(schema)(response).pipe(
    Effect.mapError(() =>
      githubError(
        "decode",
        "GitHub API returned a malformed answer",
        response.status
      )
    )
  );

export const makeGitHubClient = Effect.fnUntraced(function* makeGitHubClient(
  options: GitHubClientOptions
) {
  const http = yield* HttpClient.HttpClient;
  const {
    backoffMs = 1000,
    maxPages = 10,
    maxRetries = 4,
    maxWaitMs = 60_000,
  } = options;
  const apiBase = options.apiBase.replace(/\/+$/u, "");

  const send = Effect.fnUntraced(function* send(
    input: GitHubRequest,
    url: string,
    etag: string | null
  ) {
    const token = yield* options.token;
    let outgoing = HttpClientRequest.make(input.method)(url).pipe(
      HttpClientRequest.setHeaders({
        accept: "application/vnd.github+json",
        authorization: `Bearer ${token}`,
        "user-agent": "factory-collector",
        "x-github-api-version": "2022-11-28",
        ...(etag === null ? {} : { "if-none-match": etag }),
      })
    );
    if (input.body !== undefined) {
      outgoing = yield* HttpClientRequest.bodyJson(outgoing, input.body).pipe(
        Effect.mapError(() =>
          githubError("config", "the GitHub request body cannot be encoded")
        )
      );
    }
    const answer = yield* http.execute(outgoing).pipe(
      Effect.timeoutOption(Duration.seconds(10)),
      Effect.mapError(() =>
        githubError("network", "cannot reach the GitHub API")
      )
    );
    if (answer._tag === "None") {
      return yield* githubError("network", "the GitHub API request timed out");
    }
    const response = answer.value;
    const { status } = response;
    if (status === 304 || (status >= 200 && status < 300)) {
      return { notModified: status === 304, response };
    }
    return yield* classifyFailure(response);
  });

  const request = Effect.fnUntraced(function* request(
    input: GitHubRequest,
    etag: string | null,
    requestLabel: string
  ) {
    const url = urlForRequest(apiBase, input);
    if (url === null) {
      return yield* githubError(
        "http",
        "a GitHub pagination link escaped the API origin"
      );
    }
    const schedule: Schedule.Schedule<number, GitHubError> =
      Schedule.recurs(maxRetries);
    return yield* send(input, url, etag).pipe(
      Effect.retry({
        schedule: schedule.pipe(
          Schedule.addDelay(({ attempt, input: error, now }) => {
            const wait = Math.min(
              maxWaitMs,
              Math.max(
                backoffMs * 2 ** (attempt - 1),
                (error.retryAfterSeconds ?? 0) * 1000,
                error.retryAfterAtMillis === undefined
                  ? 0
                  : error.retryAfterAtMillis - now,
                error.kind === "rate-limit"
                  ? (error.rateLimitResetSeconds ?? 0) * 1000 - now
                  : 0
              )
            );
            return Console.log(
              `[collector] ${requestLabel}: ${error.message} — waiting ${wait}ms before retry`
            ).pipe(Effect.as(Duration.millis(wait)));
          })
        ),
        while: isRetryable,
      })
    );
  });

  const listOpenIssues: CollectorClient["listOpenIssues"] = Effect.fnUntraced(
    function* listOpenIssues(repo, listOptions = {}) {
      const query = {
        direction: "desc",
        per_page: "100",
        sort: "updated",
        state: "open",
        ...(listOptions.since ? { since: listOptions.since } : {}),
      };
      const issues = new Map<number, IssueRef>();
      let path: string | null = `/repos/${repo}/issues`;
      let etag = listOptions.etag ?? null;
      let pages = 0;
      while (path !== null) {
        if (pages >= maxPages) {
          yield* Console.log(
            `[collector] ${repo}: pagination cap reached (${maxPages} pages) — resuming from the cursor next tick`
          );
          break;
        }
        const first = pages === 0;
        const { response, notModified } = yield* request(
          { method: "GET", path, ...(first ? { query } : {}) },
          first ? etag : null,
          `${repo}: list issues`
        );
        if (notModified) {
          if (first) {
            return { etag, issues: [], notModified: true, pages: 0 };
          }
          return yield* githubError(
            "decode",
            "GitHub returned 304 for an unconditional page",
            304
          );
        }
        const entries = yield* readJson(response, Schema.Array(Schema.Unknown));
        for (const entry of entries) {
          const ref = asIssueRef(entry);
          if (ref === null) {
            continue;
          }
          const existing = issues.get(ref.number);
          if (
            existing === undefined ||
            Date.parse(ref.updatedAt) >= Date.parse(existing.updatedAt)
          ) {
            issues.set(ref.number, ref);
          }
        }
        if (first) {
          etag = headerValue(response, "etag");
        }
        pages += 1;
        path = nextPageUrl(headerValue(response, "link"));
      }
      return { etag, issues: [...issues.values()], notModified: false, pages };
    }
  );

  const getIssue: CollectorClient["getIssue"] = Effect.fnUntraced(
    function* getIssue(repo, issueNumber) {
      const { response, notModified } = yield* request(
        { method: "GET", path: `/repos/${repo}/issues/${issueNumber}` },
        null,
        `${repo}: get issue #${issueNumber}`
      );
      return notModified
        ? null
        : asIssueRef(yield* readJson(response, Schema.Unknown));
    }
  );

  const addLabels: CollectorClient["addLabels"] = Effect.fnUntraced(
    function* addLabels(repo, issueNumber, labels) {
      yield* request(
        {
          body: { labels },
          method: "POST",
          path: `/repos/${repo}/issues/${issueNumber}/labels`,
        },
        null,
        `${repo}: queue issue #${issueNumber}`
      );
    }
  );

  return { addLabels, getIssue, listOpenIssues } satisfies CollectorClient;
});
