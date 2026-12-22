#!/usr/bin/env node
import { NodeServices } from "@effect/platform-node";
import { ProcessLive } from "@homelab/process/live";
import { Effect, Layer } from "effect";

import { isMainModule, writeOutcome } from "./cli-entry.ts";
import { exitCodeForError } from "./errors.ts";
import { runOnePasswordServiceAccount } from "./onepassword-sa.ts";
import { SecretPromptLive } from "./prompt.ts";

const MainLayer = Layer.mergeAll(
  NodeServices.layer,
  ProcessLive.pipe(Layer.provide(NodeServices.layer)),
  SecretPromptLive
);

if (isMainModule(import.meta.url)) {
  const exitCode = await Effect.runPromise(
    runOnePasswordServiceAccount(process.argv.slice(2)).pipe(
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
