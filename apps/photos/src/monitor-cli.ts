import { parseArgs } from "node:util";

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Console, Effect, Layer } from "effect";
import { catch as catchEffect } from "effect/Effect";

import { NotificationLive, runMonitor } from "./monitor.ts";
import { HostDiskLive } from "./storage.ts";

const usage = "Usage: monitor [--test]";
const program = Effect.gen(function* monitorCommand() {
  const { values } = yield* Effect.try({
    catch: () => "invalid_arguments" as const,
    try: () =>
      parseArgs({
        options: {
          help: { short: "h", type: "boolean" },
          test: { type: "boolean" },
        },
      }),
  });
  if (values.help) {
    yield* Console.log(usage);
    return 0;
  }
  return yield* runMonitor(process.env, values.test ?? false);
}).pipe(
  catchEffect(() => Console.error(usage).pipe(Effect.as(2))),
  Effect.provide(
    Layer.mergeAll(HostDiskLive, NotificationLive).pipe(
      Layer.provideMerge(NodeServices.layer)
    )
  )
);

NodeRuntime.runMain(
  program.pipe(
    Effect.tap((code) =>
      Effect.sync(() => {
        process.exitCode = code;
      })
    )
  ),
  { disableErrorReporting: true }
);
