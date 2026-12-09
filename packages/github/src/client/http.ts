import { Clock, Duration, Effect, Option } from "effect";
import { Headers, HttpClientRequest } from "effect/http";
import type { HttpClient, HttpClientResponse } from "effect/http";

import type { Settings } from "./config.ts";
import type { GitHubError } from "./errors.ts";
import { githubError, isRetryable } from "./errors.ts";
import type { GitHubRequest } from "./github.ts";

export interface Attempt {
  readonly notModified: boolean;
  readonly response: HttpClientResponse.HttpClientResponse;
}

export const headerValue = (
  response: HttpClientResponse.HttpClientResponse,
  name: string
): string | null => Option.getOrNull(Headers.get(response.headers, name));

const headerSeconds = (
  response: HttpClientResponse.HttpClientResponse,
  name: string
): number | null => {
  const raw = headerValue(response, name);
  return raw !== null && /^\d+$/u.test(raw) ? Number(raw) : null;
};

// 401 is a credential refusal, not a transient one. 403/429 carrying a
// rate-limit signal is the retryable rate-limit; every other 403 is a
// permanent refusal. 5xx is a server fault; the rest is http.
const classifyFailure = (
  response: HttpClientResponse.HttpClientResponse
): GitHubError => {
  const { status } = response;
  const remaining = headerValue(response, "x-ratelimit-remaining");
  const retryAfterSeconds = headerSeconds(response, "retry-after");
  const rateLimitResetSeconds = headerSeconds(response, "x-ratelimit-reset");
  const primaryRateLimit =
    (status === 403 || status === 429) && remaining === "0";
  const secondaryRateLimit =
    status === 429 || (status === 403 && retryAfterSeconds !== null);
  if (status === 401) {
    return githubError(
      "auth",
      `GitHub API rejected the token (HTTP ${status})`,
      status
    );
  }
  if (primaryRateLimit || secondaryRateLimit) {
    return githubError(
      "rate-limit",
      `GitHub rate limit hit (HTTP ${status})`,
      status,
      { rateLimitResetSeconds, retryAfterSeconds }
    );
  }
  if (status >= 500) {
    return githubError(
      "server",
      `GitHub API server error (HTTP ${status})`,
      status,
      { rateLimitResetSeconds, retryAfterSeconds }
    );
  }
  return githubError(
    "http",
    `GitHub API request failed (HTTP ${status})`,
    status
  );
};

// GitHub's own wait hint wins when it is longer than the exponential
// backoff, and a primary rate limit waits for the reset epoch when that
// is in the future. The configured ceiling caps every wait so a hostile
// or mistaken reset header cannot stall a caller indefinitely.
const waitMillis = (
  error: GitHubError,
  attempt: number,
  settings: Settings
): Effect.Effect<number> =>
  Effect.gen(function* () {
    const waits: number[] = [settings.backoffMs * 2 ** attempt];
    if (error.retryAfterSeconds !== null) {
      waits.push(error.retryAfterSeconds * 1000);
    }
    if (error.rateLimitResetSeconds !== null) {
      const nowMillis = yield* Clock.currentTimeMillis;
      const resetWait = error.rateLimitResetSeconds * 1000 - nowMillis;
      if (resetWait > 0) {
        waits.push(resetWait);
      }
    }
    return Math.min(settings.maxWaitMs, Math.max(...waits));
  });

const urlFor = (apiBase: string, request: GitHubRequest): string | null => {
  const absolute =
    request.path.startsWith("http://") || request.path.startsWith("https://");
  if (absolute) {
    // A Link header must not be able to send the bearer token to another
    // origin, so only URLs under the configured API base are followed.
    return request.path === apiBase || request.path.startsWith(`${apiBase}/`)
      ? request.path
      : null;
  }
  const path = request.path.startsWith("/") ? request.path : `/${request.path}`;
  const search = new URLSearchParams(request.query ?? {}).toString();
  return `${apiBase}${path}${search === "" ? "" : `?${search}`}`;
};

export const urlForRequest = urlFor;

const buildRequest = (
  settings: Settings,
  token: string,
  request: GitHubRequest,
  url: string,
  etag: string | null
): Effect.Effect<HttpClientRequest.HttpClientRequest, GitHubError> =>
  Effect.gen(function* () {
    let built = HttpClientRequest.make(request.method)(url).pipe(
      HttpClientRequest.setHeaders({
        accept: "application/vnd.github+json",
        authorization: `Bearer ${token}`,
        "user-agent": settings.userAgent,
        "x-github-api-version": "2022-11-28",
        ...(request.body === undefined
          ? {}
          : { "content-type": "application/json" }),
        ...(etag === null ? {} : { "if-none-match": etag }),
      })
    );
    if (request.body !== undefined) {
      built = yield* HttpClientRequest.bodyJson(built, request.body).pipe(
        Effect.mapError(() =>
          githubError("config", "the GitHub request body cannot be encoded")
        )
      );
    }
    return built;
  });

// One wire attempt. Transport failures, timeouts, and non-2xx statuses
// become typed errors here; decoding happens after the retry loop so a
// malformed answer is never retried as if the network had failed.
const sendOnce = (
  client: HttpClient.HttpClient,
  settings: Settings,
  token: string,
  request: GitHubRequest,
  url: string,
  etag: string | null
): Effect.Effect<Attempt, GitHubError> =>
  Effect.gen(function* () {
    const built = yield* buildRequest(settings, token, request, url, etag);
    const response = yield* client.execute(built).pipe(
      Effect.timeoutOption(Duration.millis(settings.timeoutMs)),
      Effect.mapError(() =>
        githubError("network", "cannot reach the GitHub API")
      ),
      Effect.flatMap((result) =>
        result._tag === "None"
          ? Effect.fail(
              githubError("network", "the GitHub API request timed out")
            )
          : Effect.succeed(result.value)
      )
    );
    const { status } = response;
    if (status === 304) {
      return { notModified: true, response };
    }
    if (status >= 200 && status < 300) {
      return { notModified: false, response };
    }
    return yield* classifyFailure(response);
  });

export const sendWithRetry = (
  client: HttpClient.HttpClient,
  tokenProvider: {
    readonly token: Effect.Effect<string, GitHubError>;
  },
  settings: Settings,
  request: GitHubRequest,
  url: string,
  etag: string | null
): Effect.Effect<Attempt, GitHubError> => {
  const go = (attempt: number): Effect.Effect<Attempt, GitHubError> =>
    Effect.gen(function* () {
      const token = yield* tokenProvider.token;
      return yield* sendOnce(client, settings, token, request, url, etag).pipe(
        Effect.catch((error) => {
          if (!isRetryable(error) || attempt >= settings.maxRetries) {
            return Effect.fail(error);
          }
          return Effect.gen(function* () {
            const wait = yield* waitMillis(error, attempt, settings);
            yield* Effect.sleep(Duration.millis(wait));
            return yield* go(attempt + 1);
          });
        })
      );
    });
  return go(0);
};

// A listing asks for the cache on its first page (absent etag), forbids
// it on later pages so a page body always arrives, and sends an explicit
// validator when the caller has one.
export const etagField = (
  first: boolean,
  etag: string | null | undefined
): { readonly etag?: string | null } => {
  if (!first) {
    return { etag: null };
  }
  return etag === undefined ? {} : { etag };
};
