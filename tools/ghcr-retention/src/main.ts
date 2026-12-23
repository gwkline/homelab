#!/usr/bin/env node
import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { ProcessLive } from "@homelab/process/live";
import { Config, ConfigProvider, Console, Effect, Layer } from "effect";
import { FetchHttpClient } from "effect/http";

import { githubError } from "../../../packages/github/src/client/errors.ts";
import { GitHubLive } from "../../../packages/github/src/client/live.ts";
import { GitHubToken } from "../../../packages/github/src/client/token.ts";
import { decodeSettings } from "./config.ts";
import { RegistryLive } from "./registry.ts";
import { runRetention } from "./run.ts";

const tokenLayer = Layer.effect(
  GitHubToken,
  Effect.gen(function* tokenLayerProgram() {
    const gh = yield* Config.String("GH_TOKEN").pipe(Config.withDefault(""));
    const github = yield* Config.String("GITHUB_TOKEN").pipe(
      Config.withDefault("")
    );
    const token = gh.length > 0 ? gh : github;
    return GitHubToken.of({
      token:
        token.length === 0
          ? Effect.fail(
              githubError("auth", "the GitHub token is not configured")
            )
          : Effect.succeed(token),
    });
  })
);

const provider = Layer.succeed(ConfigProvider.ConfigProvider)(
  ConfigProvider.fromEnv()
);

const gitHub = GitHubLive.pipe(
  Layer.provide(
    Layer.mergeAll(
      FetchHttpClient.layer,
      tokenLayer.pipe(Layer.provide(provider)),
      provider
    )
  )
);

const runtime = Layer.mergeAll(
  ProcessLive.pipe(Layer.provide(NodeServices.layer)),
  NodeServices.layer,
  gitHub,
  RegistryLive,
  provider
);

const program = Effect.gen(function* retentionMain() {
  const settings = yield* decodeSettings(process.env, process.argv.slice(2));
  const outcome = yield* runRetention(settings);
  for (const line of outcome.lines) {
    yield* Console.log(line);
  }
}).pipe(Effect.provide(runtime));

NodeRuntime.runMain(
  program.pipe(
    Effect.tapError((failure) =>
      Console.error(`[ghcr-retention] ${failure.message}`)
    )
  ),
  { disableErrorReporting: true }
);
