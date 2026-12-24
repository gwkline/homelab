#!/usr/bin/env node
import { NodeServices } from "@effect/platform-node";
import { ProcessLive } from "@homelab/process/live";
import { Effect, Layer } from "effect";

import { runNewJobCli } from "./run.ts";

const runtime = ProcessLive.pipe(Layer.provide(NodeServices.layer));

const report = await Effect.runPromise(
  runNewJobCli(process.argv.slice(2)).pipe(Effect.provide(runtime))
);

for (const line of report.stdout) {
  console.log(line);
}
for (const line of report.stderr) {
  console.error(line);
}
process.exitCode = report.exitCode;
