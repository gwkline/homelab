import path from "node:path";

import { Deferred, Effect, Fiber, Stream } from "effect";
import type { Duration } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { failPerf, PerfError } from "./errors.ts";

const LISTENING = /istening on http:\/\/\[::\]:(?<port>\d+)/u;
const STOP_GRACE = "12 seconds";

const productionExecutable = path.resolve(
  import.meta.dirname,
  "../server/dist/console-server"
);

/**
 * A server owned by the current scope. The child receives exactly `env`,
 * and closing the scope sends SIGTERM, then SIGKILL after the grace period.
 */
export const spawnServer = Effect.fnUntraced(function* spawnServer(
  args: readonly string[],
  env: Record<string, string>,
  executable = process.execPath
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const handle = yield* spawner.spawn(
    ChildProcess.make(executable, args, {
      env,
      extendEnv: false,
      forceKillAfter: STOP_GRACE,
      stdin: "ignore",
    })
  );
  let output = "";
  const port = yield* Deferred.make<number, PerfError>();
  const reader = yield* handle.all.pipe(
    Stream.decodeText,
    Stream.runForEach((chunk) => {
      output += chunk;
      const found = LISTENING.exec(output)?.groups?.port;
      return found === undefined
        ? Effect.void
        : Deferred.succeed(port, Number(found));
    }),
    Effect.ensuring(
      Effect.suspend(() =>
        Deferred.fail(
          port,
          new PerfError({
            message: `server exited before listening: ${output}`,
          })
        )
      )
    ),
    Effect.forkScoped
  );

  return {
    /** Everything printed, once the process has closed its pipes. */
    closedOutput: Fiber.join(reader).pipe(Effect.map(() => output)),
    exitStatus: handle.exitStatus,
    isRunning: handle.isRunning,
    listening: Deferred.await(port).pipe(
      Effect.timeoutOrElse({
        duration: "20 seconds",
        orElse: () => failPerf(`server never listened: ${output}`),
      })
    ),
    output: Effect.sync(() => output),
    pid: handle.pid,
    stop: (forceKillAfter: Duration.Input = STOP_GRACE) =>
      // The process can exit between the check and the signal, so a failed
      // signal is left to the exit status to explain.
      handle
        .kill({ forceKillAfter, killSignal: "SIGTERM" })
        .pipe(
          Effect.ignore,
          Effect.when(handle.isRunning),
          Effect.andThen(handle.exitStatus)
        ),
  };
});

export const spawnProductionServer = (env: Record<string, string>) =>
  spawnServer([], env, productionExecutable);
