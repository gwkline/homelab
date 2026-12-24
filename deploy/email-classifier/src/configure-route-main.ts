import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { ProcessLive } from "@homelab/process/live";
import { Effect, Layer } from "effect";

import { configureRouteCli } from "./configure-route.ts";

if (
  process.argv[1] &&
  pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url
) {
  NodeRuntime.runMain(
    configureRouteCli.pipe(
      Effect.provide(Layer.provideMerge(ProcessLive, NodeServices.layer))
    )
  );
}
