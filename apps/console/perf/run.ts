// The perf runner (SP-24): all three budgets in one command — the
// bundle sizes, the server soak, the 10k-row table — so CI enforces
// the rebuild's promises with one step, and a human reproduces any
// break with the same command.
import path from "node:path";

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Console, Effect } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

const steps = [
  "bundle.ts",
  "soak.ts",
  "fps.ts",
  "production-smoke.ts",
  "production-reliability.ts",
] as const;

// Each step runs as its own process, in order, because determinism is
// the point of a perf run: one step's leak cannot poison the next
// step's measurement.
const run = Effect.gen(function* perf() {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  let failed = false;
  for (const step of steps) {
    yield* Console.log(`perf: ${step}`);
    const status = yield* Effect.scoped(
      spawner
        .spawn(
          ChildProcess.make(
            process.execPath,
            [
              "--experimental-strip-types",
              path.join(import.meta.dirname, step),
            ],
            {
              forceKillAfter: "30 seconds",
              stderr: "inherit",
              stdin: "inherit",
              stdout: "inherit",
            }
          )
        )
        .pipe(Effect.flatMap((child) => child.exitStatus))
    );
    failed ||= status._tag !== "Exited" || status.code !== 0;
  }
  if (failed) {
    yield* Console.error("perf: a budget broke");
    process.exitCode = 1;
    return;
  }
  yield* Console.log("perf: every budget held");
});

run.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain);
