import { parseArgs } from "node:util";

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Console, Effect, Layer } from "effect";
import { catch as catchEffect } from "effect/Effect";

import { HostDiskLive, normalizeUuid, printStorage } from "./storage.ts";

const usage = "Usage: storage <mount> <filesystem_uuid> --incoming-gb <GB>";
const program = Effect.gen(function* storageCommand() {
  const { positionals, values } = yield* Effect.try({
    catch: () => "invalid_arguments" as const,
    try: () =>
      parseArgs({
        allowPositionals: true,
        options: {
          help: { short: "h", type: "boolean" },
          "incoming-gb": { type: "string" },
        },
      }),
  });
  if (values.help) {
    yield* Console.log(usage);
    return 0;
  }
  const [mount, expected] = positionals;
  const uuid = normalizeUuid(expected);
  const incoming = values["incoming-gb"]?.trim();
  if (
    positionals.length !== 2 ||
    mount === undefined ||
    uuid === null ||
    incoming === undefined ||
    !/^[+-]?[0-9](?:_?[0-9])*$/u.test(incoming)
  ) {
    yield* Console.error(usage);
    return 2;
  }
  const gb = BigInt(incoming.replaceAll("_", ""));
  if (gb < 0n) {
    yield* Console.error(usage);
    return 2;
  }
  return yield* printStorage(mount, uuid, gb);
}).pipe(
  catchEffect(() => Console.error(usage).pipe(Effect.as(2))),
  Effect.provide(HostDiskLive.pipe(Layer.provide(NodeServices.layer)))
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
