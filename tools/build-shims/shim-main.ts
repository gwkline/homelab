import { readFile } from "node:fs/promises";

import { Effect, Option, Schema } from "effect";

import { log, REFUSED, tools } from "../resource-guard/config.ts";
import type { Environment } from "../resource-guard/config.ts";
import { guard } from "../resource-guard/guard.ts";
import type { Argument } from "../resource-guard/linux.ts";
import { isMain, launchArguments, runMain } from "../resource-guard/runtime.ts";
import { defaultMap } from "./installer.ts";

const parseMap = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.String))
);

const shim = Effect.fnUntraced(function* shim(
  invoked: string | undefined,
  args: readonly Argument[],
  env: Environment
) {
  const tool = tools.find((name) => name === invoked);
  if (!tool) {
    log("real command mapping unavailable; refusing work");
    return REFUSED;
  }
  const executable = yield* Effect.option(
    Effect.tryPromise(async () => {
      const commands = parseMap(
        await readFile(env.WORK_GUARD_COMMAND_MAP ?? defaultMap, "utf-8")
      );
      return commands[tool];
    })
  );
  if (Option.isNone(executable) || executable.value === undefined) {
    log("real command mapping unavailable; refusing work");
    return REFUSED;
  }
  return yield* guard(
    ["build", "--tool", tool, "--", executable.value, ...args],
    env
  );
});

if (isMain(import.meta.url)) {
  const { args, env, invoked } = launchArguments();
  void runMain(shim(invoked, args, env));
}
