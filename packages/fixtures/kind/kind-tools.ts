import { fileURLToPath } from "node:url";

import { Context, Effect, Layer, Stream } from "effect";
import { ChildProcess } from "effect/process";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import { ScenarioError } from "./scenario-error.ts";

export const root = fileURLToPath(new URL("../../../", import.meta.url));

type LocalCommand = "docker" | "kind" | "node";
export interface KubeEnv {
  readonly KUBECONFIG: string;
}

// Keep the fixture-only executables and the streaming watch out of the
// application's allowlisted, buffered Process service.
export class KindTools extends Context.Service<
  KindTools,
  {
    readonly run: (
      command: LocalCommand,
      args: readonly string[]
    ) => Effect.Effect<string, ScenarioError>;
    readonly watch: (
      url: string,
      seconds: number,
      env: KubeEnv
    ) => Stream.Stream<string, ScenarioError>;
  }
>()("homelab/fixtures/KindTools") {}

export const kindToolsLive = Layer.effect(
  KindTools,
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner;
    return KindTools.of({
      run: Effect.fnUntraced(
        function* (command, args) {
          const child = yield* spawner.spawn(
            ChildProcess.make(command, args, {
              cwd: root,
              extendEnv: true,
              forceKillAfter: "2 seconds",
              stderr: command === "kind" ? "ignore" : "inherit",
            })
          );
          const [code, stdout] = yield* Effect.all(
            [child.exitCode, Stream.mkString(Stream.decodeText(child.stdout))],
            { concurrency: "unbounded" }
          );
          if (code !== 0) {
            return yield* new ScenarioError({
              message: `${command} exited with code ${code}`,
            });
          }
          return stdout;
        },
        Effect.scoped,
        Effect.timeout("1 minute"),
        (effect, command) =>
          effect.pipe(
            Effect.mapError((error) =>
              error instanceof ScenarioError
                ? error
                : new ScenarioError({
                    message: `could not complete ${command}`,
                  })
            )
          )
      ),
      watch: (url, seconds, env) =>
        spawner
          .streamLines(
            ChildProcess.make(
              "kubectl",
              ["get", `--request-timeout=${seconds}s`, "--raw", url],
              {
                cwd: root,
                env: { ...env },
                extendEnv: true,
                forceKillAfter: "2 seconds",
              }
            )
          )
          .pipe(
            Stream.mapError(
              () =>
                new ScenarioError({
                  message: "Could not read the crashy watch",
                })
            )
          ),
    });
  })
);
