import { Effect, Layer, Ref, Schema } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";

import { settingsFromConfig } from "./config.ts";
import type { GitHubError } from "./errors.ts";
import { githubError } from "./errors.ts";
import type {
  GitHubClientService,
  GitHubListRequest,
  GitHubRequest,
  GitHubResponse,
} from "./github.ts";
import { GitHub } from "./github.ts";
import {
  etagField,
  headerValue,
  sendWithRetry,
  urlForRequest,
} from "./http.ts";
import type { Attempt } from "./http.ts";
import { nextPageUrl } from "./pagination.ts";
import { GitHubToken } from "./token.ts";

// See `GitHubClientService`: every schema this client accepts decodes
// without Effect services, so this alias keeps the boundary honest.
type BodySchema = Schema.Codec<unknown, unknown, never, never>;

const decodeBody = <S extends BodySchema>(
  response: HttpClientResponse.HttpClientResponse,
  schema: S
): Effect.Effect<S["Type"], GitHubError> =>
  HttpClientResponse.schemaBodyJson(schema)(response).pipe(
    Effect.mapError(() =>
      githubError("decode", "GitHub API returned a malformed answer")
    )
  );

const responseFor = <A>(
  attempt: Attempt,
  body: A | null,
  etag: string | null
): GitHubResponse<A> => ({
  body,
  etag,
  nextPageUrl: nextPageUrl(headerValue(attempt.response, "link")),
  notModified: attempt.notModified,
  status: attempt.response.status,
});

// The live layer. The ETag cache is keyed by the fully built URL so a
// conditional request can only reuse the validator of the same resource
// and query; a 304 keeps the cached validator and returns no body.
export const GitHubLive = Layer.effect(
  GitHub,
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const tokenProvider = yield* GitHubToken;
    const settings = yield* settingsFromConfig;
    const etags = yield* Ref.make<ReadonlyMap<string, string>>(new Map());

    const cachedEtag = (url: string): Effect.Effect<string | null> =>
      Effect.map(Ref.get(etags), (cache) => cache.get(url) ?? null);

    const rememberEtag = (
      url: string,
      etag: string | null
    ): Effect.Effect<void> => {
      if (etag === null) {
        return Effect.void;
      }
      return Ref.update(
        etags,
        (cache) => new Map([...cache, [url, etag] as const])
      );
    };

    const request = <S extends BodySchema>(
      input: GitHubRequest,
      schema: S
    ): Effect.Effect<GitHubResponse<S["Type"]>, GitHubError> =>
      Effect.gen(function* () {
        const url = urlForRequest(settings.apiBase, input);
        if (url === null) {
          return yield* githubError(
            "http",
            "a GitHub pagination link escaped the API origin"
          );
        }
        const etag =
          input.etag === undefined ? yield* cachedEtag(url) : input.etag;
        const attempt = yield* sendWithRetry(
          client,
          tokenProvider,
          settings,
          input,
          url,
          etag
        );
        if (attempt.notModified) {
          return responseFor(attempt, null, etag);
        }
        const body = yield* decodeBody(attempt.response, schema);
        const responseEtag = headerValue(attempt.response, "etag");
        yield* rememberEtag(url, responseEtag);
        return responseFor(attempt, body, responseEtag);
      });

    const requestVoid = (
      input: GitHubRequest
    ): Effect.Effect<GitHubResponse<null>, GitHubError> =>
      Effect.gen(function* () {
        const url = urlForRequest(settings.apiBase, input);
        if (url === null) {
          return yield* githubError(
            "http",
            "a GitHub pagination link escaped the API origin"
          );
        }
        const etag =
          input.etag === undefined ? yield* cachedEtag(url) : input.etag;
        const attempt = yield* sendWithRetry(
          client,
          tokenProvider,
          settings,
          input,
          url,
          etag
        );
        if (attempt.notModified) {
          return responseFor(attempt, null, etag);
        }
        const responseEtag = headerValue(attempt.response, "etag");
        yield* rememberEtag(url, responseEtag);
        return responseFor(attempt, null, responseEtag);
      });

    const list = <S extends BodySchema>(
      input: GitHubListRequest,
      itemSchema: S
    ): Effect.Effect<
      {
        etag: string | null;
        items: readonly S["Type"][];
        notModified: boolean;
        pages: number;
      },
      GitHubError
    > =>
      Effect.gen(function* () {
        const pageSchema = Schema.Array(itemSchema);
        const maxPages = input.maxPages ?? settings.maxPages;
        const { etag: initialEtag, query: initialQuery } = input;
        const items: S["Type"][] = [];
        let path: string | null = input.path;
        let query = initialQuery;
        let etag: string | null = initialEtag ?? null;
        let pages = 0;
        let first = true;
        while (path !== null) {
          if (pages >= maxPages) {
            break;
          }
          const answer: GitHubResponse<readonly S["Type"][]> = yield* request(
            {
              ...input,
              ...etagField(first, input.etag),
              path,
              ...(query === undefined ? {} : { query }),
            },
            pageSchema
          );
          const {
            body,
            etag: pageEtag,
            nextPageUrl: next,
            notModified,
          } = answer;
          if (notModified) {
            return {
              etag: pageEtag,
              items: [],
              notModified: true,
              pages: 0,
            };
          }
          if (body === null) {
            return yield* githubError(
              "decode",
              "GitHub API returned an empty page"
            );
          }
          if (first) {
            etag = pageEtag;
            first = false;
          }
          items.push(...body);
          pages += 1;
          path = next;
          query = undefined;
        }
        return { etag, items, notModified: false, pages };
      });

    const service: GitHubClientService = {
      list,
      request,
      requestVoid,
    };
    return GitHub.of(service);
  })
);
