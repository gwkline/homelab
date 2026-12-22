import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { Effect } from "effect";

import { log, REFUSED } from "./config.ts";

export const isMain = (url: string): boolean =>
  Boolean(
    process.argv[1] && pathToFileURL(realpathSync(process.argv[1])).href === url
  );

export const launchArguments = () => {
  const [optionsKey, invoked, ...args] = process.argv.slice(2);
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => key !== optionsKey)
  );
  const options = optionsKey ? process.env[optionsKey] : undefined;
  if (options !== undefined) {
    env.NODE_OPTIONS = options;
  }
  return { args, env, invoked };
};

// The guard must receive the original signal and finish group teardown before exit.
export const runMain = async <E>(
  program: Effect.Effect<number, E>
): Promise<void> => {
  try {
    process.exitCode = await Effect.runPromise(program);
  } catch {
    log("guard operation failed; refusing work");
    process.exitCode = REFUSED;
  }
};
