import { Data } from "effect";

type GitHubErrorKind =
  | "auth"
  | "config"
  | "decode"
  | "http"
  | "network"
  | "rate-limit"
  | "server";

// Messages include only fixed text and status codes, never request or response data.
export class GitHubError extends Data.TaggedError("GitHubError")<{
  readonly kind: GitHubErrorKind;
  readonly message: string;
  readonly rateLimitResetSeconds?: number;
  readonly retryAfterAtMillis?: number;
  readonly retryAfterSeconds?: number;
  readonly status: number;
}> {}

export const githubError = (
  kind: GitHubErrorKind,
  message: string,
  status = 0
) => new GitHubError({ kind, message, status });

export const isRetryable = (error: GitHubError): boolean =>
  error.kind === "network" ||
  error.kind === "rate-limit" ||
  error.kind === "server";
