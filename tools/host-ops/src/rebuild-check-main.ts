#!/usr/bin/env node
import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { ProcessLive } from "@homelab/process/live";
import { Effect, Layer } from "effect";
import { FetchHttpClient } from "effect/http";

import { isMainModule, repoRootFrom, writeOutcome } from "./cli-entry.ts";
import { exitCodeForError } from "./errors.ts";
import { HttpProbeLive } from "./http-probe.ts";
import { parseRebuildArgs } from "./rebuild-check-parse.ts";
import { runRebuildCheck } from "./rebuild-check.ts";

const MainLayer = Layer.mergeAll(
  NodeServices.layer,
  ProcessLive.pipe(Layer.provide(NodeServices.layer)),
  HttpProbeLive.pipe(Layer.provide(FetchHttpClient.layer))
);

if (isMainModule(import.meta.url)) {
  NodeRuntime.runMain(
    parseRebuildArgs(process.argv.slice(2)).pipe(
      Effect.flatMap(({ phase, scope }) =>
        runRebuildCheck(phase, repoRootFrom(import.meta.url), scope)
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
