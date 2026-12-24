#!/usr/bin/env node
import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Effect, Layer } from "effect";
import { FetchHttpClient } from "effect/http";

import { parseBootstrapArgs, runBootstrap } from "./bootstrap.ts";
import { isMainModule, repoRootFrom, writeOutcome } from "./cli-entry.ts";
import { exitCodeForError } from "./errors.ts";
import { HostExecLive } from "./host-exec.ts";
import { HttpProbeLive } from "./http-probe.ts";
import { SecretPromptLive } from "./prompt.ts";

const MainLayer = Layer.mergeAll(
  NodeServices.layer,
  HostExecLive.pipe(Layer.provide(NodeServices.layer)),
  HttpProbeLive.pipe(Layer.provide(FetchHttpClient.layer)),
  SecretPromptLive
);

if (isMainModule(import.meta.url)) {
  NodeRuntime.runMain(
    parseBootstrapArgs(process.argv.slice(2)).pipe(
      Effect.flatMap((request) =>
        runBootstrap(request, {
          euid: process.geteuid?.() ?? 1000,
          osReleasePath: "/etc/os-release",
          repoRoot: repoRootFrom(import.meta.url),
        })
      ),
      Effect.provide(MainLayer),
      Effect.matchEffect({
        onFailure: (error) =>
          Effect.sync(() => {
            process.stderr.write(`${error.message}\n`);
            process.exitCode = exitCodeForError(error);
          }),
        onSuccess: (outcome) =>
          writeOutcome(outcome).pipe(
            Effect.andThen(
              Effect.sync(() => {
                process.exitCode = outcome.exitCode;
              })
            )
          ),
      })
    ),
    { disableErrorReporting: true }
  );
}
