#!/usr/bin/env node
import { NodeServices } from "@effect/platform-node";
import { ProcessLive } from "@homelab/process/live";
import { Config, ConfigProvider, Effect, Layer } from "effect";
import { FetchHttpClient } from "effect/http";

import { githubError } from "../../../packages/github/src/client/errors.ts";
import { GitHubLive } from "../../../packages/github/src/client/live.ts";
import { GitHubToken } from "../../../packages/github/src/client/token.ts";
import { decodeSettings } from "./config.ts";
import { RegistryLive } from "./registry.ts";
import { runRetention } from "./run.ts";

interface Report {
  readonly exitCode: number;
  readonly stderr: readonly string[];
  readonly stdout: readonly string[];
}

// The workflow injects GH_TOKEN; the console client's own source reads
// GITHUB_TOKEN. Accept either so the retention keeps running under the
// workflow until the token name is unified.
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

const program = Effect.gen(function* programProgram() {
  const settings = yield* decodeSettings(process.env, process.argv.slice(2));
  return yield* runRetention(settings);
}).pipe(Effect.provide(runtime));

const report = await Effect.runPromise(
  program.pipe(
    Effect.match({
      onFailure: (error): Report => ({
        exitCode: 1,
        stderr: [`[ghcr-retention] ${error.message}`],
        stdout: [],
      }),
      onSuccess: (outcome): Report => ({
        exitCode: 0,
        stderr: [],
        stdout: [...outcome.lines],
      }),
    })
  )
);

for (const line of report.stdout) {
  console.log(line);
}
for (const line of report.stderr) {
  console.error(line);
}
process.exitCode = report.exitCode;
