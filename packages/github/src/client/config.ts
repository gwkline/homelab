import { Config, Effect } from "effect";

import type { GitHubError } from "./errors.ts";
import { githubError } from "./errors.ts";
import { DEFAULT_MAX_PAGES } from "./github.ts";

export interface Settings {
  readonly apiBase: string;
  readonly backoffMs: number;
  readonly maxPages: number;
  readonly maxRetries: number;
  readonly maxWaitMs: number;
  readonly timeoutMs: number;
  readonly userAgent: string;
}

const withoutTrailingSlash = (url: string): string =>
  url.endsWith("/") ? url.slice(0, -1) : url;

// The address, retry budget, and request identity come from Config so a
// deployment can point at GitHub Enterprise or a fake server without a
// code change. A bad value fails the layer as "config", never a crash.
export const settingsFromConfig: Effect.Effect<Settings, GitHubError> =
  Effect.all({
    apiBase: Config.String("GITHUB_API_BASE").pipe(
      Config.withDefault("https://api.github.com")
    ),
    backoffMs: Config.Number("GITHUB_BACKOFF_MS").pipe(
      Config.withDefault(1000)
    ),
    maxPages: Config.Number("GITHUB_MAX_PAGES").pipe(
      Config.withDefault(DEFAULT_MAX_PAGES)
    ),
    maxRetries: Config.Number("GITHUB_MAX_RETRIES").pipe(Config.withDefault(4)),
    maxWaitMs: Config.Number("GITHUB_MAX_WAIT_MS").pipe(
      Config.withDefault(60_000)
    ),
    timeoutMs: Config.Number("GITHUB_REQUEST_TIMEOUT_MS").pipe(
      Config.withDefault(10_000)
    ),
    userAgent: Config.String("GITHUB_USER_AGENT").pipe(
      Config.withDefault("homelab-console")
    ),
  }).pipe(
    Effect.mapError(() =>
      githubError("config", "the GitHub client configuration is invalid")
    ),
    Effect.map((settings) => ({
      ...settings,
      apiBase: withoutTrailingSlash(settings.apiBase),
    }))
  );
