#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Cause, Effect, Exit } from "effect";

import { runWorker } from "./lifecycle.ts";

if (
  process.argv[1] !== undefined &&
  pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url
) {
  NodeRuntime.runMain(
    runWorker(process.env, import.meta.dirname).pipe(
      Effect.provide(NodeServices.layer),
      Effect.tap((code) =>
        Effect.sync(() => {
          process.exitCode = code;
        })
      )
    ),
    {
      disableErrorReporting: true,
      teardown(exit, onExit) {
        if (Exit.isSuccess(exit)) {
          onExit(0);
        } else {
          const interrupted = Cause.hasInterruptsOnly(exit.cause);
          if (!interrupted) {
            process.stderr.write(
              "[worker] FATAL: worker setup or artifact I/O failed\n"
            );
          }
          onExit(interrupted ? 143 : 1);
        }
      },
    }
  );
}
