#!/usr/bin/env node
import { constants } from "node:os";

import { NodeServices } from "@effect/platform-node";
import { ProcessLive } from "@homelab/process/live";
import { Effect, Layer } from "effect";

import { runCli } from "./cli.ts";

const runtime = ProcessLive.pipe(Layer.provideMerge(NodeServices.layer));

const abort = new AbortController();
const interrupt = (signal: NodeJS.Signals) => {
  if (!abort.signal.aborted) {
    process.exitCode = 128 + constants.signals[signal];
    abort.abort();
  }
};

process.on("SIGINT", interrupt);
process.on("SIGTERM", interrupt);
try {
  const exitCode = await Effect.runPromise(
    runCli(process.argv[1], process.argv.slice(2), process.env).pipe(
      Effect.provide(runtime)
    ),
    { signal: abort.signal }
  );
  if (!abort.signal.aborted) {
    process.exitCode = exitCode;
  }
} catch (error) {
  if (!abort.signal.aborted) {
    throw error;
  }
} finally {
  process.off("SIGINT", interrupt);
  process.off("SIGTERM", interrupt);
}
