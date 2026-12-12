import { ConfigProvider, Effect, Layer } from "effect";
import { FetchHttpClient } from "effect/http";

import { GitHubLive } from "../live.ts";
import { GitHubToken } from "../token.ts";

// The live layer with a fake server, a fixed token, and only the
// configuration a test cares about; everything else keeps its default.
export const session = (
  port: number,
  env: Readonly<Record<string, string>> = {}
) =>
  GitHubLive.pipe(
    Layer.provide(
      Layer.mergeAll(
        FetchHttpClient.layer,
        Layer.succeed(GitHubToken)(
          GitHubToken.of({ token: Effect.succeed("test-token") })
        ),
        Layer.succeed(ConfigProvider.ConfigProvider)(
          ConfigProvider.fromEnvRecord({
            GITHUB_API_BASE: `http://127.0.0.1:${port}`,
            ...env,
          })
        )
      )
    )
  );
