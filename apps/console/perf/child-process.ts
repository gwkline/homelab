import type { ChildProcessByStdio } from "node:child_process";
import type { Readable } from "node:stream";

import { Effect } from "effect";

export type FixtureChild = ChildProcessByStdio<null, Readable, Readable>;

const failure = (message: string) => Effect.fail(new Error(message));

export const listenPort = (
  child: FixtureChild
): Effect.Effect<number, Error> => {
  let output = "";
  const listening = Effect.tryPromise({
    catch: (error) =>
      error instanceof Error ? error : new Error(String(error)),
    try: () =>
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
      }),
  });
  return Effect.race(
    listening,
    Effect.sleep("20 seconds").pipe(
      Effect.andThen(failure(`fixture server never listened: ${output}`))
    )
  );
};

export const stopChild = (child: FixtureChild): Effect.Effect<void, Error> =>
  Effect.gen(function* () {
    if (!child.kill("SIGTERM")) {
      return;
    }
    const stopped = yield* Effect.race(
      Effect.tryPromise({
        catch: (error) =>
          error instanceof Error ? error : new Error(String(error)),
        try: () =>
          new Promise<boolean>((resolve) => {
            child.once("exit", () => resolve(true));
          }),
      }),
      Effect.sleep("12 seconds").pipe(Effect.as(false))
    );
    if (!stopped) {
      child.kill("SIGKILL");
      yield* Effect.race(
        Effect.tryPromise({
          catch: (error) =>
            error instanceof Error ? error : new Error(String(error)),
          try: () =>
            new Promise<void>((resolve) => {
              child.once("exit", () => resolve());
            }),
        }),
        Effect.sleep("2 seconds")
      );
    }
  });
