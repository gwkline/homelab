import {
  Config,
  ConfigProvider,
  Context,
  Effect,
  Layer,
  Redacted,
} from "effect";

import type { GitHubError } from "./errors.ts";
import { githubError } from "./errors.ts";

// The token source is a service, not a string, because the factory mints
// short-lived GitHub App tokens: every request reads the current value
// through this effect instead of pinning one at layer construction.
export class GitHubToken extends Context.Service<
  GitHubToken,
  {
    readonly token: Effect.Effect<string, GitHubError>;
  }
>()("homelab/GitHubToken") {}

// The environment-backed source for a static personal token. The provider
// is captured at layer construction so a request needs no ConfigProvider;
// an app that mints tokens supplies its own GitHubToken layer instead.
export const GitHubTokenFromEnv = Layer.effect(
  GitHubToken,
  Effect.gen(function* () {
    const provider = yield* ConfigProvider.ConfigProvider;
    const token = Config.Redacted("GITHUB_TOKEN").pipe(
      Effect.provideService(ConfigProvider.ConfigProvider, provider),
      Effect.map(Redacted.value),
      Effect.mapError(() =>
        githubError("auth", "the GitHub token is not configured")
      )
    );
    return GitHubToken.of({ token });
  })
);
