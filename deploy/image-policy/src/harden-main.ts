#!/usr/bin/env node

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { ProcessLive } from "@homelab/process/live";
import { Effect, Layer } from "effect";

import { hardenCli, hardenTeardown } from "./harden.ts";

const Live = Layer.provideMerge(ProcessLive, NodeServices.layer);
NodeRuntime.runMain(hardenCli.pipe(Effect.provide(Live)), {
  disableErrorReporting: true,
  teardown: hardenTeardown,
});
