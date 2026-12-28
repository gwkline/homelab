import { Effect, Layer } from "effect";
import { Command, Flag } from "effect/cli";

import { run, setExitCode } from "./cli.ts";
import { monitorConfigLayer, NotificationLive, runMonitor } from "./monitor.ts";
import { HostDiskLive } from "./storage.ts";

const command = Command.make(
  "monitor",
  {
    test: Flag.Boolean("test").pipe(
      Flag.withoutNegation,
      Flag.withDefault(false)
    ),
  },
  ({ test }) => runMonitor(test).pipe(Effect.flatMap(setExitCode))
).pipe(
  Command.provide(
    Layer.mergeAll(HostDiskLive, NotificationLive, monitorConfigLayer())
  )
);

run(command, "Usage: monitor [--test]");
