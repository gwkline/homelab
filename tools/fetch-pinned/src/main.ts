import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Effect, Schema } from "effect";
import { Argument, Command, Flag } from "effect/cli";

import { installTargets, targets } from "./installer.ts";

const install = Command.make(
  "install",
  {
    bindir: Flag.String("bindir").pipe(
      Flag.withSchema(Schema.NonEmptyString),
      Flag.withDescription("Destination for installed binaries"),
      Flag.withDefault("/usr/local/bin")
    ),
    targets: Argument.Literals("targets", targets).pipe(Argument.atLeast(1)),
  },
  ({ targets: selected, bindir }) => installTargets(selected, bindir)
);

const cli = Command.make("fetch-pinned").pipe(
  Command.withDescription("Install pinned and verified tools"),
  Command.withSubcommands([install]),
  Command.run({ version: "1.0.0" }),
  Effect.provide(NodeServices.layer)
);

if (
  import.meta.main ??
  (process.argv[1] &&
    pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url)
) {
  NodeRuntime.runMain(cli);
}
