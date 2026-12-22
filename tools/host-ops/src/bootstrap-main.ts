#!/usr/bin/env node
import { NodeServices } from "@effect/platform-node";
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
  const exitCode = await Effect.runPromise(
    parseBootstrapArgs(process.argv.slice(2)).pipe(
      Effect.flatMap((request) =>
        runBootstrap(request, {
          euid: process.geteuid?.() ?? 1000,
          osReleasePath: "/etc/os-release",
          repoRoot: repoRootFrom(import.meta.url),
        })
      ),
      Effect.provide(MainLayer),
      Effect.match({
        onFailure: (error) => {
          process.stderr.write(`${error.message}\n`);
          return exitCodeForError(error);
        },
        onSuccess: (outcome) => {
          writeOutcome(outcome);
          return outcome.exitCode;
        },
      })
    )
  );
  process.exit(exitCode);
}
