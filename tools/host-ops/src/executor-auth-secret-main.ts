#!/usr/bin/env node
import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { ProcessLive } from "@homelab/process/live";
import { Effect, Layer } from "effect";

import { isMainModule, writeOutcome } from "./cli-entry.ts";
import { exitCodeForError } from "./errors.ts";
import { runExecutorAuthSecret } from "./executor-auth-secret.ts";

if (isMainModule(import.meta.url)) {
  NodeRuntime.runMain(
    runExecutorAuthSecret(process.argv.slice(2)).pipe(
      Effect.provide(ProcessLive.pipe(Layer.provideMerge(NodeServices.layer))),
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
