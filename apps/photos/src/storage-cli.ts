import { Console, Effect } from "effect";
import { Argument, Command, Flag } from "effect/cli";

import { run, setExitCode } from "./cli.ts";
import { HostDiskLive, normalizeUuid, printStorage } from "./storage.ts";

const usage = "Usage: storage <mount> <filesystem_uuid> --incoming-gb <GB>";

const incomingGb = (value: string) => {
  const decimal = value.trim();
  if (!/^[+-]?[0-9](?:_?[0-9])*$/u.test(decimal)) {
    return null;
  }
  const gb = BigInt(decimal.replaceAll("_", ""));
  return gb < 0n ? null : gb;
};

const command = Command.make(
  "storage",
  {
    incoming: Flag.String("incoming-gb"),
    mount: Argument.String("mount"),
    uuid: Argument.String("filesystem_uuid"),
  },
  Effect.fnUntraced(function* storageCommand({ mount, uuid, incoming }) {
    const expected = normalizeUuid(uuid);
    const gb = incomingGb(incoming);
    if (expected === null || gb === null) {
      yield* Console.error(usage);
      return yield* setExitCode(2);
    }
    yield* setExitCode(yield* printStorage(mount, expected, gb));
  })
).pipe(Command.provide(HostDiskLive));

run(command, usage);
