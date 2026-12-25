import path from "node:path";
import { env } from "node:process";

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Console, Data, Effect, FileSystem, Option, Schedule } from "effect";
import { ChildProcess } from "effect/process";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import { isMain, setExitCode } from "./gate-cli.ts";

const ROOT = path.join(import.meta.dirname, "../..");
const CONTAINER = "knowledge-pg";

class KnowledgePostgresFailure extends Data.TaggedError(
  "KnowledgePostgresFailure"
)<{
  readonly code: number;
  readonly message: string;
}> {}

const runDocker = Effect.fnUntraced(function* runDocker(...args: string[]) {
  const spawner = yield* ChildProcessSpawner;
  const child = yield* spawner.spawn(
    ChildProcess.make("docker", args, {
      cwd: ROOT,
      stderr: "inherit",
      stdin: "ignore",
      stdout: "inherit",
    })
  );
  const status = yield* child.exitStatus;
  return status._tag === "Signaled" ? 1 : status.code;
}, Effect.scoped);

/** `started` is the background build and run's exit code, once it has one. */
export const awaitKnowledgePostgres = Effect.fnUntraced(
  function* awaitKnowledgePostgres<E, R, E2, R2>(
    started: Effect.Effect<Option.Option<number>, E, R>,
    docker: (...args: string[]) => Effect.Effect<number, E2, R2>
  ) {
    const status = yield* started.pipe(
      Effect.repeat({
        schedule: Schedule.spaced("500 millis"),
        until: Option.isSome,
      }),
      Effect.timeoutOrElse({
        duration: "5 minutes",
        orElse: () =>
          Effect.fail(
            new KnowledgePostgresFailure({
              code: 1,
              message: "Timed out building or starting knowledge-pg",
            })
          ),
      }),
      Effect.map(Option.getOrThrow)
    );
    if (status !== 0) {
      return yield* new KnowledgePostgresFailure({
        code: status,
        message: `Failed to build or start knowledge-pg (exit ${status})`,
      });
    }

    // The image's init server listens on the socket only.
    for (let attempt = 0; attempt < 60; attempt += 1) {
      const ready = yield* docker(
        "exec",
        CONTAINER,
        "pg_isready",
        "-h",
        "127.0.0.1",
        "-U",
        "postgres",
        "-d",
        "knowledge"
      );
      if (ready === 0) {
        return;
      }
      yield* Effect.sleep("1 second");
    }
    yield* docker("logs", CONTAINER).pipe(Effect.ignore);
    return yield* new KnowledgePostgresFailure({
      code: 1,
      message: "Timed out waiting for knowledge-pg to accept TCP connections",
    });
  }
);

/** Reads what the workflow's background step leaves in RUNNER_TEMP. */
const backgroundStart = Effect.gen(function* backgroundStart() {
  const fs = yield* FileSystem.FileSystem;
  const temp = env["RUNNER_TEMP"] ?? "";
  const file = path.join(temp, `${CONTAINER}.status`);
  const text = (yield* fs.exists(file)) ? yield* fs.readFileString(file) : "";
  return {
    log: fs.readFileString(path.join(temp, `${CONTAINER}.log`)),
    status: text.endsWith("\n")
      ? Option.some(Number(text))
      : Option.none<number>(),
  };
});

if (isMain(import.meta.url)) {
  NodeRuntime.runMain(
    awaitKnowledgePostgres(
      backgroundStart.pipe(Effect.map(({ status }) => status)),
      runDocker
    ).pipe(
      Effect.ensuring(
        backgroundStart.pipe(
          Effect.flatMap(({ log }) => log),
          Effect.flatMap(Console.log),
          Effect.ignore
        )
      ),
      Effect.catchTag("KnowledgePostgresFailure", ({ code, message }) =>
        Console.error(`::error::${message}`).pipe(
          Effect.andThen(setExitCode(code))
        )
      ),
      Effect.provide(NodeServices.layer)
    )
  );
}
