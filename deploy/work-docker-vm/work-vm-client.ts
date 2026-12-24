import { Effect } from "effect";

import { clientRoot, requireReadable, runClient } from "./client.ts";
import { clientMain } from "./host.ts";

export const workVmClient = Effect.fnUntraced(function* workVmClient(
  home: string | undefined,
  args: readonly string[]
) {
  const root = yield* clientRoot(home);
  const identity = `${root}/id_ed25519`;
  const knownHosts = `${root}/known_hosts`;
  yield* requireReadable(
    [identity, knownHosts],
    "work-vm: desktop VM identity is not provisioned"
  );
  return yield* runClient("/usr/bin/ssh", [
    "-p",
    "2222",
    "-i",
    identity,
    "-o",
    "BatchMode=yes",
    "-o",
    "IdentitiesOnly=yes",
    "-o",
    "StrictHostKeyChecking=yes",
    "-o",
    `UserKnownHostsFile=${knownHosts}`,
    "-o",
    "GlobalKnownHostsFile=/dev/null",
    "-o",
    "ConnectTimeout=10",
    "workvm@10.42.1.1",
    ...args,
  ]);
});

clientMain(
  import.meta.url,
  workVmClient(process.env.HOME, process.argv.slice(2))
);
