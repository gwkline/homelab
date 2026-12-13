import { Effect, Layer, Schema } from "effect";

import type { GitHubError } from "./errors.ts";
import { githubError } from "./errors.ts";
import type {
  GitHubList,
  GitHubListRequest,
  GitHubRequest,
  GitHubResponse,
} from "./github.ts";
import { DEFAULT_MAX_PAGES, GitHub } from "./github.ts";
import { etagField } from "./http.ts";
import { nextPageUrl } from "./pagination.ts";

// One scripted answer for the fake boundary. `body` is raw JSON, decoded
// by the same schema a live answer would be, so a test exercises the
// client contract rather than a pre-typed shortcut.
export interface FakeGitHubAnswer {
  readonly body?: unknown;
  readonly etag?: string | null;
  readonly headers?: Readonly<Record<string, string>>;
  readonly nextPageUrl?: string | null;
  readonly status: number;
}

export type FakeGitHubHandler = (
  request: GitHubRequest
) => Effect.Effect<FakeGitHubAnswer, GitHubError>;

type BodySchema = Schema.Codec<unknown, unknown, never, never>;

const failureFor = (status: number): GitHubError => {
  if (status === 401) {
    return githubError(
      "auth",
      `GitHub API rejected the token (HTTP ${status})`,
      status
    );
  }
  if (status === 429) {
    return githubError(
      "rate-limit",
      `GitHub rate limit hit (HTTP ${status})`,
      status
    );
  }
  if (status >= 500) {
    return githubError(
      "server",
      `GitHub API server error (HTTP ${status})`,
      status
    );
  }
  return githubError(
    "http",
    `GitHub API request failed (HTTP ${status})`,
    status
  );
};

const linkFor = (answer: FakeGitHubAnswer): string | null => {
  const link = answer.headers?.["link"];
  return link === undefined ? null : nextPageUrl(link);
};

const decode = <S extends BodySchema>(
  answer: FakeGitHubAnswer,
  schema: S
): Effect.Effect<S["Type"], GitHubError> =>
  Schema.decodeUnknownEffect(schema)(answer.body).pipe(
    Effect.mapError(() =>
      githubError("decode", "fixture: malformed GitHub answer")
    )
  );

const page = <S extends BodySchema>(
  answer: FakeGitHubAnswer,
  schema: S
): Effect.Effect<S["Type"], GitHubError> => {
  const { status } = answer;
  if (status < 200 || status >= 300) {
    return Effect.fail(failureFor(status));
  }
  return decode(answer, schema);
};

const responseOf = <A>(
  answer: FakeGitHubAnswer,
  body: A | null
): GitHubResponse<A> => {
  const { etag = null, nextPageUrl: explicitNext, status } = answer;
  return {
    body,
    etag,
    nextPageUrl: explicitNext ?? linkFor(answer),
    notModified: status === 304,
    status,
  };
};

// An in-memory GitHub boundary for tests and dev: the handler receives
// the request the client would have sent and answers with a scripted
// status, headers, and raw body. Retries and ETag caching are transport
// concerns, so the fake answers exactly one request per call.
export const GitHubFake = (handler: FakeGitHubHandler): Layer.Layer<GitHub> =>
  Layer.succeed(GitHub)(
    GitHub.of({
      list: <S extends BodySchema>(
        request: GitHubListRequest,
        itemSchema: S
      ): Effect.Effect<GitHubList<S["Type"]>, GitHubError> =>
        Effect.gen(function* () {
          const pageSchema = Schema.Array(itemSchema);
          const maxPages = request.maxPages ?? DEFAULT_MAX_PAGES;
          const { query: initialQuery } = request;
          const items: S["Type"][] = [];
          let path: string | null = request.path;
          let query = initialQuery;
          let etag: string | null = null;
          let pages = 0;
          let first = true;
          while (path !== null) {
            if (pages >= maxPages) {
              break;
            }
            const answer: FakeGitHubAnswer = yield* handler({
              ...request,
              ...etagField(first, request.etag),
              path,
              ...(query === undefined ? {} : { query }),
            });
            const {
              etag: pageEtag = null,
              nextPageUrl: explicitNext,
              status,
            } = answer;
            if (status === 304) {
              return {
                etag: pageEtag,
                items: [],
                notModified: true,
                pages: 0,
              };
            }
            const body = yield* page(answer, pageSchema);
            if (first) {
              etag = pageEtag;
              first = false;
            }
            items.push(...body);
            pages += 1;
            path = explicitNext ?? linkFor(answer);
            query = undefined;
          }
          return { etag, items, notModified: false, pages };
        }),
      request: <S extends BodySchema>(
        request: GitHubRequest,
        schema: S
      ): Effect.Effect<GitHubResponse<S["Type"]>, GitHubError> =>
        Effect.gen(function* () {
          const answer = yield* handler(request);
          if (answer.status === 304) {
            return responseOf(answer, null);
          }
          if (answer.status < 200 || answer.status >= 300) {
            return yield* failureFor(answer.status);
          }
          const body = yield* decode(answer, schema);
          return responseOf(answer, body);
        }),
      requestVoid: (
        request: GitHubRequest
      ): Effect.Effect<GitHubResponse<null>, GitHubError> =>
        Effect.gen(function* () {
          const answer = yield* handler(request);
          if (answer.status === 304) {
            return responseOf(answer, null);
          }
          if (answer.status < 200 || answer.status >= 300) {
            return yield* failureFor(answer.status);
          }
          return responseOf(answer, null);
        }),
    })
  );
