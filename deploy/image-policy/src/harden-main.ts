import { pathToFileURL } from "node:url";

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { ProcessLive } from "@homelab/process/live";
import { Effect, Layer } from "effect";

import { hardenProgram } from "./harden.ts";

const invokedDirectly =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

// The README runs this helper after every Helm upgrade. ProcessLive supplies
// the kubectl boundary; NodeServices supplies signal handling and stdio.
if (invokedDirectly) {
  const Live = Layer.provideMerge(ProcessLive, NodeServices.layer);
  NodeRuntime.runMain(hardenProgram.pipe(Effect.provide(Live)));
}
