#!/usr/bin/env node
import { NodeRuntime } from "@effect/platform-node";
import { Effect } from "effect";

import { isMainModule, repoRootFrom, writeOutcome } from "./cli-entry.ts";
import { runQuorumGate } from "./quorum-gate.ts";

if (isMainModule(import.meta.url)) {
  const outcome = runQuorumGate(
    process.argv.slice(2),
    repoRootFrom(import.meta.url)
  );
  NodeRuntime.runMain(
    writeOutcome(outcome).pipe(
      Effect.andThen(
        Effect.sync(() => {
          process.exitCode = outcome.exitCode;
        })
      )
    )
  );
}
