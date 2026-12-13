import type { ChildProcessByStdio } from "node:child_process";
import type { Readable } from "node:stream";

import { Effect } from "effect";

import { failPerf, tryPerfPromise } from "./errors.ts";
import type { PerfError } from "./errors.ts";

export type FixtureChild = ChildProcessByStdio<null, Readable, Readable>;

export const listenPort = (
  child: FixtureChild
): Effect.Effect<number, PerfError> => {
  let output = "";
  const listening = tryPerfPromise(
    () =>
      new Promise<number>((resolve, reject) => {
        child.stdout.on("data", (chunk: Buffer) => {
          output += chunk.toString("utf-8");
          const port = /istening on http:\/\/\[::\]:(?<port>\d+)/u.exec(output)
            ?.groups?.port;
          if (port !== undefined) {
            resolve(Number(port));
          }
        });
        child.stderr.on("data", (chunk: Buffer) => {
          output += chunk.toString("utf-8");
        });
        child.once("exit", (code) => {
          reject(
            new Error(
              `fixture server exited before listen (${code}): ${output}`
            )
          );
        });
      })
  );
  return Effect.race(
    listening,
    Effect.sleep("20 seconds").pipe(
      Effect.andThen(failPerf(`fixture server never listened: ${output}`))
    )
  );
};

export const stopChild = (
  child: FixtureChild
): Effect.Effect<void, PerfError> =>
  Effect.gen(function* () {
    if (!child.kill("SIGTERM")) {
      return;
    }
    const stopped = yield* Effect.race(
      tryPerfPromise(
        () =>
          new Promise<boolean>((resolve) => {
            child.once("exit", () => resolve(true));
          })
      ),
      Effect.sleep("12 seconds").pipe(Effect.as(false))
    );
    if (!stopped) {
      child.kill("SIGKILL");
      yield* Effect.race(
        tryPerfPromise(
          () =>
            new Promise<void>((resolve) => {
              child.once("exit", () => resolve());
            })
        ),
        Effect.sleep("2 seconds")
      );
    }
  });
