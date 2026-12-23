import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { ProcessLive } from "@homelab/process/live";
import { Console, Effect, Layer } from "effect";

import { bundleProbe } from "./bundle.ts";
import { launchSmoke } from "./launcher.ts";

const program = Effect.gen(function* launch() {
  const bundle = yield* Effect.result(bundleProbe);
  if (bundle._tag === "Failure") {
    yield* Console.error(
      `FAIL: could not bundle the egress probe: ${bundle.failure.message}`
    );
    process.exitCode = 1;
    return;
  }
  process.exitCode = yield* launchSmoke(process.env, bundle.success);
}).pipe(Effect.provide(Layer.provide(ProcessLive, NodeServices.layer)));

NodeRuntime.runMain(program);
