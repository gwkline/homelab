import { NodeRuntime } from "@effect/platform-node";
import { Effect } from "effect";

import { shutdownWithRpcOpen } from "./active-rpc.ts";
import { verifyConfiguration } from "./production-config.ts";
import { coldBoots, repeatedLifecycles } from "./production-lifecycle.ts";

NodeRuntime.runMain(
  Effect.gen(function* () {
    yield* Effect.tryPromise(() => coldBoots());
    const stopped = yield* Effect.tryPromise(() => shutdownWithRpcOpen());
    process.stdout.write(
      `production SIGTERM with authenticated RPC WebSocket open: ${stopped.elapsedMs.toFixed(1)} ms; exit=${stopped.code ?? stopped.signal}\n`
    );
    if (
      stopped.elapsedMs > 12_000 ||
      stopped.signal !== null ||
      stopped.code !== 130
    ) {
      return yield* Effect.fail(
        new Error(
          "active RPC shutdown exceeded its deadline or missed expected SIGTERM exit code 130"
        )
      );
    }
    yield* Effect.tryPromise(() => verifyConfiguration());
    yield* Effect.tryPromise(() => repeatedLifecycles());
  })
);
