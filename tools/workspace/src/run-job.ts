import { realpathSync } from "node:fs";
import { constants } from "node:os";
import { pathToFileURL } from "node:url";

import { layer as childProcessLayer } from "@effect/platform-node/NodeChildProcessSpawner";
import { layer as fileSystemLayer } from "@effect/platform-node/NodeFileSystem";
import { layer as pathLayer } from "@effect/platform-node/NodePath";
import { runMain } from "@effect/platform-node/NodeRuntime";
import { processError } from "@homelab/process/errors";
import { Process } from "@homelab/process/process";
import { Console, Effect, Layer } from "effect";
import { ChildProcess } from "effect/process";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import {
  decodeSettings,
  formatRepoFailure,
  formatRepoStart,
  setupGitAuth,
  syncRepos,
  workspaceError,
} from "./workspace.ts";

const signalNumbers: Readonly<Record<string, number | undefined>> =
  constants.signals;

const runInherited = Effect.fnUntraced(function* runInherited(
  spawner: ChildProcessSpawner["Service"],
  binary: string,
  args: readonly string[],
  env?: Record<string, string>
) {
  const child = yield* spawner.spawn(
    ChildProcess.make(binary, args, {
      detached: false,
      env,
      extendEnv: true,
      stderr: "inherit",
      stdin: "inherit",
      stdout: "inherit",
    })
  );
  const status = yield* child.exitStatus;
  return status._tag === "Exited"
    ? status.code
    : 128 + (signalNumbers[status.signal] ?? 0);
}, Effect.scoped);

const inheritedGit = (
  spawner: ChildProcessSpawner["Service"],
  env?: Record<string, string>
) =>
  Process.of({
    run: ({ args, command }) =>
      runInherited(spawner, command, args, env).pipe(
        Effect.map((exitCode) => ({
          command,
          exitCode,
          stderr: "",
          stdout: "",
        })),
        Effect.mapError(() => processError("spawn", `cannot run ${command}`))
      ),
  });

const runJob = Effect.fnUntraced(function* runJob(
  environment: Readonly<Record<string, string | undefined>>
) {
  const settings = yield* decodeSettings(environment);
  const spawner = yield* ChildProcessSpawner;
  const auth = yield* setupGitAuth(settings).pipe(
    Effect.provideService(Process, inheritedGit(spawner))
  );
  yield* syncRepos(settings, {
    onResult: (result) => {
      const failure = formatRepoFailure(result);
      return failure === undefined ? Effect.void : Console.log(failure);
    },
    onStart: (operation) => Console.log(formatRepoStart(operation)),
  }).pipe(
    Effect.provideService(Process, inheritedGit(spawner, auth.environment))
  );
  const command = environment.JOB_COMMAND;
  if (!command) {
    return yield* workspaceError("decode", "JOB_COMMAND is required");
  }
  yield* Console.log(`[job] starting: ${command}`);
  const status = yield* runInherited(
    spawner,
    "sh",
    ["-c", command],
    auth.environment
  ).pipe(Effect.mapError(() => processError("spawn", "cannot run sh")));
  yield* Console.log(`[job] exited with status ${status}`);
  return status;
});

const jobLayer = Layer.provideMerge(
  childProcessLayer,
  Layer.merge(fileSystemLayer, pathLayer)
);

const [, entry] = process.argv;
if (
  import.meta.main ??
  (entry && pathToFileURL(realpathSync(entry)).href === import.meta.url)
) {
  runMain(
    runJob(process.env).pipe(
      Effect.provide(jobLayer),
      Effect.matchEffect({
        onFailure: (error) => Console.error(error.message).pipe(Effect.as(1)),
        onSuccess: Effect.succeed,
      }),
      Effect.tap((code) =>
        Effect.sync(() => {
          process.exitCode = code;
        })
      )
    )
  );
}
