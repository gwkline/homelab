#!/usr/bin/env node
import { NodeFileSystem, NodeRuntime } from "@effect/platform-node";
import { Effect } from "effect";

import { runApiEndpoint } from "./api-endpoint.ts";
import { isMainModule, writeOutcome } from "./cli-entry.ts";
import { exitCodeForError } from "./errors.ts";

if (isMainModule(import.meta.url)) {
  NodeRuntime.runMain(
    runApiEndpoint(process.argv.slice(2)).pipe(
      Effect.provide(NodeFileSystem.layer),
      Effect.match({
        onFailure: (error) => ({
          exitCode: exitCodeForError(error),
          stderr: [error.message],
          stdout: [],
        }),
        onSuccess: (outcome) => outcome,
      }),
      Effect.tap(writeOutcome),
      Effect.flatMap((outcome) =>
        Effect.sync(() => {
          process.exitCode = outcome.exitCode;
        })
      )
    ),
    { disableErrorReporting: true }
  );
}
