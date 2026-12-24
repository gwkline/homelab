import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Console, Effect, Layer } from "effect";
import { FetchHttpClient } from "effect/http";

import { shutdownWithRpcOpen } from "./active-rpc.ts";
import { failPerf } from "./errors.ts";
import { verifyConfiguration } from "./production-config.ts";
import { coldBoots, repeatedLifecycles } from "./production-lifecycle.ts";

const run = Effect.gen(function* reliability() {
  yield* coldBoots;
  const { elapsedMs, status } = yield* shutdownWithRpcOpen;
  yield* Console.log(
    `production SIGTERM with authenticated RPC WebSocket open: ${elapsedMs.toFixed(1)} ms; exit=${status._tag === "Exited" ? status.code : status.signal}`
  );
  if (elapsedMs > 12_000 || status._tag !== "Exited" || status.code !== 130) {
    return yield* failPerf(
      "active RPC shutdown exceeded its deadline or missed expected SIGTERM exit code 130"
    );
  }
  yield* verifyConfiguration;
  yield* repeatedLifecycles();
});

run.pipe(
  Effect.provide(Layer.mergeAll(NodeServices.layer, FetchHttpClient.layer)),
  NodeRuntime.runMain
);
