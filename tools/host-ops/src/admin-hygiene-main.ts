#!/usr/bin/env node
import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Effect, Layer } from "effect";

import { runAdminHygiene } from "./admin-hygiene.ts";
import { isMainModule, writeOutcome } from "./cli-entry.ts";
import { exitCodeForError } from "./errors.ts";
import { HostExecLive } from "./host-exec.ts";

const MainLayer = Layer.mergeAll(
  NodeServices.layer,
  HostExecLive.pipe(Layer.provide(NodeServices.layer))
);

if (isMainModule(import.meta.url)) {
  NodeRuntime.runMain(
    runAdminHygiene(process.argv.slice(2)).pipe(
      Effect.provide(MainLayer),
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
