import assert from "node:assert/strict";
import nodePath from "node:path";
import { env, platform } from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { NodeServices } from "@effect/platform-node";
import { Effect, FileSystem, Option, Stream } from "effect";
import { ChildProcess } from "effect/process";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

const skip =
  "SKIP: install PostgreSQL server tools for the disposable Photos permission test";
const policy = fileURLToPath(
  new URL("../sql/disable-links.sql", import.meta.url)
);
const check = fileURLToPath(new URL("../sql/check-links.sql", import.meta.url));

const run = Effect.fnUntraced(function* runCommand(
  path: string,
  command: string,
  args: readonly string[],
  stdin?: string
) {
  const spawner = yield* ChildProcessSpawner;
  return yield* Effect.scoped(
    Effect.gen(function* collectCommandOutput() {
      const child = yield* spawner.spawn(
        ChildProcess.make(command, args, {
          env: { PATH: path },
          extendEnv: false,
          stdin:
            stdin === undefined
              ? "ignore"
              : Stream.encodeText(Stream.make(stdin)),
        })
      );
      return yield* Effect.all(
        {
          exitCode: child.exitCode,
          stderr: Stream.mkString(Stream.decodeText(child.stderr)),
          stdout: Stream.mkString(Stream.decodeText(child.stdout)),
        },
        { concurrency: "unbounded" }
      );
    })
  );
});

type CommandOutput = Effect.Success<ReturnType<typeof run>>;

const success = (result: CommandOutput) => {
  assert.equal(result.exitCode, 0, result.stderr);
  return result.stdout;
};

const probe = (path: string, command: string, arg: string) =>
  run(path, command, [arg]).pipe(
    Effect.filterOrFail(
      (result) => result.exitCode === 0,
      () => command
    ),
    Effect.option
  );

const pgPath = Effect.gen(function* findPostgresTools() {
  if (platform === "win32") {
    return null;
  }
  let path = env.PATH ?? "";
  if (Option.isNone(yield* probe(path, "initdb", "--version"))) {
    const config = yield* probe(path, "pg_config", "--bindir");
    if (Option.isSome(config)) {
      path = [config.value.stdout.trim(), path].join(nodePath.delimiter);
    }
  }
  for (const command of ["initdb", "pg_ctl", "psql"]) {
    if (Option.isNone(yield* probe(path, command, "--version"))) {
      return null;
    }
  }
  return path;
});

const withPostgres = <A, E, R>(
  path: string,
  work: string,
  use: (work: string) => Effect.Effect<A, E, R>
) =>
  Effect.scoped(
    Effect.gen(function* startPostgres() {
      const fs = yield* FileSystem.FileSystem;
      const db = nodePath.join(work, "db");
      const pgCtl = (...args: string[]) =>
        run(path, "pg_ctl", ["-D", db, ...args]).pipe(Effect.map(success));
      yield* Effect.addFinalizer(() =>
        Effect.gen(function* stopPostgres() {
          if (yield* fs.exists(nodePath.join(db, "postmaster.pid"))) {
            yield* pgCtl("-m", "immediate", "-w", "stop");
          }
        }).pipe(Effect.orDie)
      );
      yield* run(path, "initdb", [
        "--no-locale",
        "--encoding=UTF8",
        "-D",
        db,
        "-U",
        "postgres",
        "--auth-local=trust",
        "--auth-host=reject",
      ]).pipe(Effect.map(success));
      yield* pgCtl(
        "-l",
        nodePath.join(work, "log"),
        "-o",
        `-c listen_addresses='' -k '${work}'`,
        "-w",
        "start"
      ).pipe(Effect.uninterruptible);
      return yield* use(work);
    })
  );

const tempDirectory = Effect.gen(function* makePostgresDirectory() {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.makeTempDirectoryScoped({
    directory: "/tmp",
    prefix: "photos-pg.",
  });
});

const query = (path: string, work: string, args: string[], stdin?: string) =>
  run(
    path,
    "psql",
    ["-X", "-h", work, "-v", "ON_ERROR_STOP=1", ...args],
    stdin
  );

const checkPolicy = Effect.fnUntraced(function* assertLinkPolicy(
  path: string,
  work: string
) {
  const app = (args: string[], stdin?: string) =>
    query(path, work, ["-U", "immich_app", "-d", "immich", ...args], stdin);
  const appOk = (...args: string[]) => app(args).pipe(Effect.map(success));
  const reject = (...args: string[]) =>
    app(args).pipe(
      Effect.map((result) => {
        assert.notEqual(
          result.exitCode,
          0,
          "Unexpected success in Photos link policy test"
        );
        return result.stderr;
      })
    );

  yield* query(
    path,
    work,
    ["-U", "postgres", "-d", "postgres"],
    "CREATE ROLE immich_app LOGIN;\nCREATE DATABASE immich OWNER immich_app;\n"
  ).pipe(Effect.map(success));
  yield* app(
    [],
    "CREATE TABLE shared_link (id integer PRIMARY KEY);\n" +
      "CREATE TABLE album_user (id integer PRIMARY KEY);\n" +
      "INSERT INTO shared_link VALUES (1);\n"
  ).pipe(Effect.map(success));
  yield* reject("-f", policy);
  assert.equal(
    (yield* appOk("-Atc", "SELECT count(*) FROM shared_link")).trim(),
    "1"
  );
  yield* appOk("-c", "DELETE FROM shared_link");
  yield* reject("-f", check);
  yield* appOk("-c", "GRANT INSERT ON shared_link TO PUBLIC");
  yield* reject("-f", policy);
  yield* appOk("-c", "REVOKE INSERT ON shared_link FROM PUBLIC");
  yield* reject("-f", check);
  yield* query(path, work, [
    "-U",
    "postgres",
    "-d",
    "immich",
    "-c",
    "CREATE ROLE extra; GRANT extra TO immich_app",
  ]).pipe(Effect.map(success));
  yield* appOk("-c", "GRANT INSERT (id) ON shared_link TO extra");
  yield* reject("-f", policy);
  yield* appOk("-c", "REVOKE INSERT (id) ON shared_link FROM extra");
  yield* appOk("-f", policy);
  yield* appOk("-f", policy);
  yield* appOk("-f", check);
  assert.match(
    yield* reject("-c", "INSERT INTO shared_link VALUES (2)"),
    /permission denied for table shared_link/u
  );
  yield* appOk("-c", "INSERT INTO album_user VALUES (1)");
  assert.equal(
    (yield* appOk("-Atc", "SELECT count(*) FROM album_user")).trim(),
    "1"
  );
  yield* appOk("-c", "GRANT INSERT ON shared_link TO immich_app");
  yield* reject("-f", check);
});

const runWithNode = <A, E>(
  effect: Effect.Effect<A, E, NodeServices.NodeServices>
) => Effect.runPromise(effect.pipe(Effect.provide(NodeServices.layer)));

const path = await runWithNode(pgPath);

if (path === null) {
  test("Photos public link permission check", { skip }, () => {});
} else {
  test("Photos public link permission check", () =>
    runWithNode(
      Effect.scoped(
        Effect.gen(function* exerciseLinkPolicy() {
          const work = yield* tempDirectory;
          yield* withPostgres(path, work, (socket) =>
            checkPolicy(path, socket)
          );
        })
      )
    ));

  test("Photos temporary Postgres is stopped and removed after a SQL failure", () =>
    runWithNode(
      Effect.gen(function* verifyCleanupAfterFailure() {
        const fs = yield* FileSystem.FileSystem;
        const work = yield* Effect.scoped(
          Effect.gen(function* causeSqlFailure() {
            const directory = yield* tempDirectory;
            const result = yield* withPostgres(path, directory, (socket) =>
              query(path, socket, [
                "-U",
                "postgres",
                "-d",
                "postgres",
                "-c",
                "SELECT * FROM photos_missing_table",
              ]).pipe(
                Effect.flatMap((output) =>
                  output.exitCode === 0
                    ? Effect.succeed(output.stdout)
                    : Effect.fail(output.stderr)
                )
              )
            ).pipe(Effect.result);
            assert.equal(result._tag, "Failure");
            assert.match(
              String(result.failure),
              /relation "photos_missing_table" does not exist/u
            );
            assert.match(
              yield* fs.readFileString(nodePath.join(directory, "log")),
              /database system is shut down/u
            );
            assert.equal(
              yield* fs.exists(
                nodePath.join(directory, "db", "postmaster.pid")
              ),
              false
            );
            return directory;
          })
        );
        assert.equal(yield* fs.exists(work), false);
      })
    ));
}
