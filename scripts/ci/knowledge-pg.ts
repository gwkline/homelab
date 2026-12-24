import path from "node:path";

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Console, Data, Effect } from "effect";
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

export const startKnowledgePostgres = Effect.fnUntraced(
  function* startKnowledgePostgres<E, R>(
    docker: (...args: string[]) => Effect.Effect<number, E, R>
  ) {
    const status = yield* Effect.gen(function* buildAndStart() {
      const build = yield* docker(
        "build",
        "-t",
        CONTAINER,
        "apps/knowledge/tests/postgres"
      );
      if (build !== 0) {
        return build;
      }
      return yield* docker(
        "run",
        "-d",
        "--name",
        CONTAINER,
        "-p",
        "5432:5432",
        "-e",
        "POSTGRES_PASSWORD=knowledge",
        "-e",
        "POSTGRES_DB=knowledge",
        CONTAINER
      );
    }).pipe(
      Effect.timeoutOrElse({
        duration: "5 minutes",
        orElse: () =>
          Effect.fail(
            new KnowledgePostgresFailure({
              code: 1,
              message: "Timed out building or starting knowledge-pg",
            })
          ),
      })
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

if (isMain(import.meta.url)) {
  NodeRuntime.runMain(
    startKnowledgePostgres(runDocker).pipe(
      Effect.catchTag("KnowledgePostgresFailure", ({ code, message }) =>
        Console.error(`::error::${message}`).pipe(
          Effect.andThen(setExitCode(code))
        )
      ),
      Effect.provide(NodeServices.layer)
    )
  );
}
