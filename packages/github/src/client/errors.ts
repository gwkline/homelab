import { Data, Schema } from "effect";

// The failure kinds the GitHub boundary can surface. They stay distinct
// because a caller reacts differently to each: auth is a credential
// problem, rate-limit and server are worth retrying, network never
// reached GitHub, decode means the answer broke the API contract, and
// http is a permanent refusal such as 404.
export const GitHubErrorKind = Schema.Literals([
  "auth",
  "config",
  "decode",
  "http",
  "network",
  "rate-limit",
  "server",
]);
export type GitHubErrorKind = typeof GitHubErrorKind.Type;

// Messages carry fixed strings and status codes only: never the token,
// a URL with a query string, or a response body.
export class GitHubError extends Data.TaggedError("GitHubError")<{
  readonly kind: GitHubErrorKind;
  readonly message: string;
  readonly status: number;
  readonly retryAfterSeconds: number | null;
  readonly rateLimitResetSeconds: number | null;
}> {}

export interface GitHubErrorHints {
  readonly rateLimitResetSeconds?: number | null;
  readonly retryAfterSeconds?: number | null;
}

export const githubError = (
  kind: GitHubErrorKind,
  message: string,
  status = 0,
  hints: GitHubErrorHints = {}
): GitHubError =>
  new GitHubError({
    kind,
    message,
    rateLimitResetSeconds: hints.rateLimitResetSeconds ?? null,
    retryAfterSeconds: hints.retryAfterSeconds ?? null,
    status,
  });

// A retry only helps when GitHub answered badly for a moment (5xx or a
// rate limit) or was not reached at all. A 401, 404, or a malformed
// answer gets worse on retry and must surface immediately.
export const isRetryable = (error: GitHubError): boolean =>
  error.kind === "network" ||
  error.kind === "rate-limit" ||
  error.kind === "server";
