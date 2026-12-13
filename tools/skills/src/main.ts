#!/usr/bin/env node
import { NodeServices } from "@effect/platform-node";
import { ProcessLive } from "@homelab/process/live";
import { Effect, Layer } from "effect";

import { cleanMessage } from "./status.ts";
import { runFromEnv } from "./sync.ts";

const Runtime = Layer.merge(
  ProcessLive.pipe(Layer.provide(NodeServices.layer)),
  NodeServices.layer
);

interface Report {
  readonly exitCode: number;
  readonly stderr: readonly string[];
  readonly stdout: readonly string[];
}

const program = runFromEnv(process.env).pipe(Effect.provide(Runtime));

const report = await Effect.runPromise(
  program.pipe(
    Effect.match({
      onFailure: (error): Report => ({
        exitCode: 1,
        stderr: [`skills-sync FAILED: ${cleanMessage(error.message)}`],
        stdout: [],
      }),
      onSuccess: (outcome): Report => ({
        exitCode: 0,
        stderr: [
          ...outcome.warnings.map(
            (warning) => `skills-sync WARNING: ${warning}`
          ),
          ...outcome.removed.map(
            (path) => `skills-sync: removed stale link ${path}`
          ),
        ],
        stdout: [
          `skills-sync status: ${outcome.statusLine}`,
          `skills-sync OK: ref=${outcome.ref} commit=${outcome.commit.slice(0, 7)} skills=${outcome.skillCount} target=${outcome.target}`,
        ],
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
