import path from "node:path";

import {
  Cause,
  Console,
  Effect,
  Exit,
  FileSystem,
  Schema,
  Stream,
} from "effect";
import { ChildProcess } from "effect/process";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

export class KindCommandError extends Schema.TaggedError<
  KindCommandError,
  { readonly brand: unique symbol }
>()("KindCommandError", { message: Schema.String }) {}

interface CommandOptions {
  readonly cwd?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly input?: string;
  readonly stdout?: "capture" | "inherit";
}

export const runCommand = Effect.fnUntraced(function* runCommand(
  command: string,
  args: readonly string[],
  { cwd, env, input, stdout = "inherit" }: CommandOptions = {}
) {
  const spawner = yield* ChildProcessSpawner;
  const label = [command, ...args].join(" ");
  const child = ChildProcess.make(command, args, {
    cwd,
    env,
    forceKillAfter: "2 seconds",
    stderr: "inherit",
    stdin:
      input === undefined ? "ignore" : Stream.encodeText(Stream.make(input)),
    stdout: stdout === "capture" ? "pipe" : "inherit",
  });
  const { code, output } = yield* Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(child);
      return yield* Effect.all(
        {
          code: handle.exitCode,
          output:
            stdout === "capture"
              ? handle.stdout.pipe(
                  Stream.decodeText(),
                  Stream.tap((chunk) =>
                    Effect.sync(() => process.stdout.write(chunk))
                  ),
                  Stream.mkString
                )
              : Effect.succeed(""),
        },
        { concurrency: "unbounded" }
      );
    })
  ).pipe(
    Effect.mapError(
      (error) =>
        new KindCommandError({ message: `${label} failed: ${error.message}` })
    )
  );
  if (code !== 0) {
    return yield* new KindCommandError({
      message: `${label} failed (exit ${code})`,
    });
  }
  return output;
});

export interface KindCluster {
  readonly cluster: string;
  readonly cwd?: string;
  readonly env: NodeJS.ProcessEnv;
  readonly kubeconfig: string;
  readonly scratch: string;
}

interface KindOptions<EA, RA, ER, RR> {
  readonly cluster: string;
  readonly cwd?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly scratchPrefix: string;
  readonly keep?: boolean;
  readonly acquire: (kind: KindCluster) => Effect.Effect<unknown, EA, RA>;
  readonly release: (kind: KindCluster) => Effect.Effect<unknown, ER, RR>;
}

export const withKind = Effect.fnUntraced(function* withKind<
  A,
  E,
  R,
  EA,
  RA,
  ER,
  RR,
>(
  options: KindOptions<EA, RA, ER, RR>,
  use: (kind: KindCluster) => Effect.Effect<A, E, R>
) {
  const fs = yield* FileSystem.FileSystem;
  // Register teardown before provisioning, which can fail after creating the cluster.
  const kind = yield* Effect.acquireRelease(
    fs.makeTempDirectory({ prefix: options.scratchPrefix }).pipe(
      Effect.map((scratch): KindCluster => {
        const kubeconfig = path.join(scratch, "kubeconfig");
        return {
          cluster: options.cluster,
          ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
          env: { ...(options.env ?? process.env), KUBECONFIG: kubeconfig },
          kubeconfig,
          scratch,
        };
      })
    ),
    (resource, exit) =>
      Effect.gen(function* () {
        if (Exit.isFailure(exit)) {
          yield* runCommand("kubectl", ["get", "pods", "-A"], resource).pipe(
            Effect.ignore
          );
        }
        if (!options.keep) {
          yield* options.release(resource).pipe(
            Effect.andThen(
              fs.remove(resource.scratch, { force: true, recursive: true })
            ),
            Effect.catchCause((cause) =>
              Effect.gen(function* () {
                yield* Console.error("cleanup failed:", Cause.pretty(cause));
                yield* runCommand(
                  "kind",
                  ["delete", "cluster", "--name", resource.cluster],
                  resource
                ).pipe(Effect.ignore);
                return yield* Effect.failCause(cause);
              })
            ),
            Effect.orDie
          );
        }
      })
  );
  yield* options.acquire(kind);
  return yield* use(kind);
}, Effect.scoped);
