#!/usr/bin/env node
import { NodeServices } from "@effect/platform-node";
import { ProcessLive } from "@homelab/process/live";
import { Effect, Layer } from "effect";

import { runSmoke } from "./run.ts";

const runtime = ProcessLive.pipe(Layer.provide(NodeServices.layer));

process.exitCode = await Effect.runPromise(
  runSmoke(process.argv.slice(2), process.env, process.argv[1]).pipe(
    Effect.provide(runtime)
  )
);
