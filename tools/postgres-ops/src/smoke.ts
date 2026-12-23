#!/usr/bin/env node
import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { ProcessLive } from "@homelab/process/live";
import { Effect, Layer } from "effect";

import { runSmoke } from "./run.ts";

const runtime = ProcessLive.pipe(Layer.provide(NodeServices.layer));

NodeRuntime.runMain(
  runSmoke(process.argv.slice(2), process.env, process.argv[1]).pipe(
    Effect.tap((code) =>
      Effect.sync(() => {
        process.exitCode = code;
      })
    ),
    Effect.provide(runtime)
  )
);
