#!/usr/bin/env node
// oxlint-disable promise/prefer-await-to-callbacks -- Effect combinators
import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Console, Effect } from "effect";

import { runSmokeTest, smokeDependencies } from "./smoke-test.ts";

NodeRuntime.runMain(
  smokeDependencies.pipe(
    Effect.flatMap((deps) => runSmokeTest(process.env, deps)),
    Effect.provide(NodeServices.layer),
    Effect.tapError((error) => Console.error(`SMOKE FAIL: ${error.message}`))
  ),
  { disableErrorReporting: true }
);
