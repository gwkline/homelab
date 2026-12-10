#!/usr/bin/env node
import { NodeServices } from "@effect/platform-node";
import { ProcessLive } from "@homelab/process/live";
import { Effect, Layer } from "effect";

import { decodeArgs } from "./args.ts";
import type { NewJobError } from "./errors.ts";
import type { NewJobOutcome } from "./run.ts";
import { runNewJob } from "./run.ts";

const runtime = ProcessLive.pipe(Layer.provide(NodeServices.layer));

const program = Effect.gen(function* mainProgram() {
  const request = yield* decodeArgs(process.argv.slice(2));
  return yield* runNewJob(request);
}).pipe(Effect.provide(runtime));

// A usage mistake keeps the old script's exit 2 and prints only the usage
// line; everything else is a failed run and exits 1 with the tool's prefix.
const report = await Effect.runPromise(
  program.pipe(
    Effect.match({
      onFailure: (error: NewJobError): NewJobOutcome => ({
        exitCode: error.kind === "usage" ? 2 : 1,
        stderr: [
          error.kind === "usage" ? error.message : `[new-job] ${error.message}`,
        ],
        stdout: [],
      }),
      onSuccess: (outcome) => outcome,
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
