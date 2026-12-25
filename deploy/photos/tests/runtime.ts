// Disposable Docker host only. No published ports, cluster access or real accounts.
import { createHash, randomBytes } from "node:crypto";

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Data, Effect, Fiber, FileSystem, Path, Stream } from "effect";
import { ChildProcess } from "effect/process";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

class RuntimeFailure extends Data.TaggedError("RuntimeFailure")<{
  readonly message: string;
}> {}

const photos = new URL("..", import.meta.url).pathname;
const pilot = new URL("../../../apps/photos/src/pilot.ts", import.meta.url)
  .pathname;

const ROLE_SQL = `\\getenv password DB_PASSWORD
CREATE ROLE immich_app LOGIN PASSWORD :'password';
ALTER DATABASE immich OWNER TO immich_app;
`;
const EXTENSIONS_SQL = `CREATE EXTENSION IF NOT EXISTS vchord CASCADE;
CREATE EXTENSION IF NOT EXISTS earthdistance CASCADE;
`;
const PING =
  'node -e "fetch(\\"http://127.0.0.1:2283/api/server/ping\\").then(r=>process.exit(r.ok?0:1))"';

interface RunOptions {
  readonly command?: string;
  readonly stderr?: "ignore" | "inherit";
  readonly stdin?: string | Stream.Stream<Uint8Array, unknown>;
  readonly stdout?:
    | "ignore"
    | "inherit"
    | "capture"
    | { readonly file: string };
}

const psql = (user: string) => ["psql", "-X", "-U", user, "-d", "immich"];

const secret = (bytes: number) =>
  Effect.sync(() => randomBytes(bytes).toString("hex"));

const program = Effect.gen(function* verifyRuntime() {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner;
  // Generated credentials reach docker through the environment, never argv.
  const env: Record<string, string> = {};

  const exec = (args: readonly string[], options: RunOptions = {}) =>
    Effect.scoped(
      Effect.gen(function* execProgram() {
        const { command = "docker", stdin, stdout = "inherit" } = options;
        const handle = yield* spawner.spawn(
          ChildProcess.make(command, [...args], {
            env,
            extendEnv: true,
            stderr: options.stderr ?? "inherit",
            stdin:
              typeof stdin === "string"
                ? Stream.encodeText(Stream.make(stdin))
                : ((stdin as Stream.Stream<Uint8Array> | undefined) ??
                  "ignore"),
            stdout:
              typeof stdout === "string" && stdout !== "capture"
                ? stdout
                : "pipe",
          })
        );
        let output = "";
        if (stdout === "capture") {
          output = yield* handle.stdout.pipe(
            Stream.decodeText,
            Stream.mkString
          );
        } else if (typeof stdout !== "string") {
          yield* Stream.run(handle.stdout, fs.sink(stdout.file));
        }
        return { code: yield* handle.exitCode, output: output.trim() };
      })
    );
  const run = (args: readonly string[], options?: RunOptions) =>
    exec(args, options).pipe(
      Effect.filterOrFail(
        ({ code }) => code === 0,
        ({ code }) =>
          new RuntimeFailure({
            message: `${options?.command ?? "docker"} ${args[0]} exited with code ${code}`,
          })
      ),
      Effect.map(({ output }) => output)
    );
  const quiet = (args: readonly string[]) => run(args, { stdout: "ignore" });

  const workloads = yield* fs.readFileString(
    path.join(photos, "base/workloads.yaml")
  );
  const image = (repository: string) => {
    const found = workloads
      .split("\n")
      .map((line) => line.trim().split(/\s+/u))
      .find(
        ([key, value]) =>
          key === "image:" && value?.startsWith(`${repository}:`)
      )?.[1];
    return found !== undefined && /@sha256:[0-9a-f]{64}$/u.test(found)
      ? Effect.succeed(found)
      : Effect.fail(
          new RuntimeFailure({ message: `no pinned image for ${repository}` })
        );
  };
  const postgres = yield* image("ghcr.io/immich-app/postgres");
  const valkey = yield* image("docker.io/valkey/valkey");
  const immich = yield* image("ghcr.io/immich-app/immich-server");

  const network = `photos-${yield* secret(8)}`;
  yield* Effect.acquireRelease(
    quiet(["network", "create", "--internal", network]),
    () => Effect.ignore(quiet(["network", "rm", network]))
  );
  const containers: string[] = [];
  const servers: string[] = [];
  const removeStack = Effect.suspend(() =>
    Effect.forEach(
      [...servers.splice(0), ...containers.splice(0)],
      (id) => quiet(["rm", "-fv", id]),
      { discard: true }
    )
  );
  yield* Effect.addFinalizer(() => Effect.ignore(removeStack));
  const work = yield* fs.makeTempDirectoryScoped();

  const pull = (reference: string) =>
    exec(["image", "inspect", reference], {
      stderr: "ignore",
      stdout: "ignore",
    }).pipe(
      Effect.flatMap(({ code }) =>
        code === 0 ? Effect.void : run(["pull", "-q", reference])
      ),
      Effect.forkScoped
    );
  const immichPull = yield* pull(immich);
  const postgresPull = yield* pull(postgres);
  const valkeyPull = yield* pull(valkey);

  const cards = path.join(work, "cards");
  const generateCards = yield* run([pilot, "create", cards], {
    command: process.execPath,
  }).pipe(
    Effect.andThen(run(["-R", "a+rX", cards], { command: "chmod" })),
    Effect.forkScoped
  );

  const create = (args: readonly string[], cleanup = containers) =>
    Effect.uninterruptible(
      run(
        [
          "create",
          "--network",
          network,
          "--user",
          "1000:1000",
          "--cap-drop",
          "ALL",
          "--security-opt",
          "no-new-privileges",
          "--log-driver",
          "none",
          ...args,
        ],
        { stdout: "capture" }
      ).pipe(Effect.tap((id) => Effect.sync(() => cleanup.unshift(id))))
    );
  const ready = (id: string, name: string, probe: string) =>
    Effect.gen(function* readyProgram() {
      for (let attempt = 0; attempt < 480; attempt += 1) {
        const running = yield* run(
          ["inspect", "-f", "{{.State.Running}}", id],
          { stdout: "capture" }
        );
        if (running !== "true") {
          return yield* new RuntimeFailure({
            message: `${name} exited during startup`,
          });
        }
        const { code } = yield* exec(["exec", id, "sh", "-c", probe], {
          stderr: "ignore",
          stdout: "ignore",
        });
        if (code === 0) {
          return;
        }
        yield* Effect.sleep("250 millis");
      }
      return yield* new RuntimeFailure({
        message: `${name} readiness timed out`,
      });
    });

  env.POSTGRES_PASSWORD = yield* secret(32);
  env.DB_PASSWORD = yield* secret(32);
  env.REDIS_PASSWORD = yield* secret(32);
  env.account = yield* secret(24);
  env.member_a = yield* secret(24);
  env.member_b = yield* secret(24);

  // The server image has Node but no dependencies, so the sharing check
  // travels with the `effect` package it imports.
  const smoke = path.join(work, "smoke");
  const effectPackage = new URL(".", import.meta.resolve("effect/package.json"))
    .pathname;
  yield* fs.makeDirectory(path.join(smoke, "node_modules"), {
    recursive: true,
  });
  yield* fs.writeFileString(
    path.join(smoke, "package.json"),
    '{"type":"module"}'
  );
  yield* fs.copyFile(
    path.join(photos, "tests/sharing.ts"),
    path.join(smoke, "sharing.ts")
  );
  yield* run(["-R", "a+rX", smoke], { command: "chmod" });

  const database = Effect.gen(function* databaseProgram() {
    const db = yield* create([
      "--network-alias",
      "immich-db",
      "--shm-size",
      "128m",
      "--tmpfs",
      "/var/lib/postgresql:rw,uid=1000,gid=1000",
      "-e",
      "POSTGRES_PASSWORD",
      "-e",
      "POSTGRES_DB=immich",
      "-e",
      "POSTGRES_INITDB_ARGS=--data-checksums",
      "-e",
      "PGDATA=/var/lib/postgresql/19/docker",
      postgres,
      "postgres",
      "-c",
      "config_file=/etc/postgresql/postgresql.conf",
      "-c",
      "fsync=off",
      "-c",
      "synchronous_commit=off",
      "-c",
      "full_page_writes=off",
    ]);
    yield* quiet(["start", db]);
    yield* ready(
      db,
      "PostgreSQL",
      "pg_isready -h 127.0.0.1 -U postgres -d immich"
    );
    yield* run(
      [
        "exec",
        "-i",
        "-e",
        "DB_PASSWORD",
        db,
        ...psql("postgres"),
        "-v",
        "ON_ERROR_STOP=1",
      ],
      { stdin: ROLE_SQL }
    );
    yield* run(["cp", path.join(photos, "sql"), `${db}:/tmp/`]);
    return db;
  });
  const policy = (db: string, name: string) =>
    run(["exec", db, ...psql("immich_app"), "-f", `/tmp/sql/${name}.sql`]);

  const startValkey = Effect.gen(function* startValkeyProgram() {
    yield* Fiber.join(valkeyPull);
    const cache = yield* create([
      "--network-alias",
      "immich-cache",
      "--tmpfs",
      "/data:rw,uid=1000,gid=1000",
      valkey,
      "valkey-server",
      "--aclfile",
      "/tmp/users.acl",
      "--appendonly",
      "yes",
    ]);
    const hash = createHash("sha256")
      .update(env.REDIS_PASSWORD ?? "")
      .digest("hex");
    const acl = path.join(work, "users.acl");
    yield* fs.writeFileString(acl, `user default on #${hash} ~* &* +@all\n`);
    // The container's user has to read it after docker cp makes root the owner.
    yield* fs.chmod(acl, 0o644);
    yield* run(["cp", acl, `${cache}:/tmp/users.acl`]);
    yield* quiet(["start", cache]);
    yield* ready(cache, "Valkey", "valkey-cli ping 2>&1 | grep -q NOAUTH");
  });

  const prepareImmich = Effect.gen(function* prepareImmichProgram() {
    yield* Fiber.join(immichPull);
    const server = yield* create(
      [
        "-v",
        "/data",
        "--tmpfs",
        "/cache:rw,uid=1000,gid=1000",
        "-e",
        "DB_HOSTNAME=immich-db",
        "-e",
        "DB_DATABASE_NAME=immich",
        "-e",
        "DB_USERNAME=immich_app",
        "-e",
        "DB_VECTOR_EXTENSION=vectorchord",
        "-e",
        "DB_PASSWORD",
        "-e",
        "REDIS_HOSTNAME=immich-cache",
        "-e",
        "REDIS_PASSWORD",
        "-e",
        "IMMICH_CONFIG_FILE=/tmp/config.json",
        immich,
      ],
      servers
    );
    yield* Effect.all(
      [
        run([
          "cp",
          path.join(photos, "base/config.json"),
          `${server}:/tmp/config.json`,
        ]),
        run(["cp", smoke, `${server}:/tmp/`]).pipe(
          Effect.andThen(
            run([
              "cp",
              effectPackage,
              `${server}:/tmp/smoke/node_modules/effect`,
            ])
          )
        ),
        // Keep the anonymous media volume through the restart, as with a bound claim.
        run([
          "run",
          "--rm",
          "--network",
          "none",
          "--volumes-from",
          server,
          "--user",
          "0",
          "--cap-drop",
          "ALL",
          "--cap-add",
          "CHOWN",
          "--security-opt",
          "no-new-privileges",
          "--entrypoint",
          "chown",
          immich,
          "1000:1000",
          "/data",
        ]),
      ],
      { concurrency: "unbounded", discard: true }
    );
    return server;
  });
  const services = Effect.all([prepareImmich, startValkey], {
    concurrency: "unbounded",
  }).pipe(Effect.map(([server]) => server));

  const exercise = (server: string, phase: string) =>
    Effect.gen(function* exerciseProgram() {
      yield* quiet(["start", server]);
      yield* ready(server, "Immich", PING);
      yield* run([
        "exec",
        "-e",
        "account",
        "-e",
        "member_a",
        "-e",
        "member_b",
        server,
        "node",
        "/tmp/smoke/sharing.ts",
        phase,
      ]);
    });
  // Only the synthetic server volume is mounted, with no access to the host.
  const media = (
    server: string,
    args: readonly string[],
    options: RunOptions
  ) =>
    run(
      [
        "run",
        "--rm",
        "-i",
        "--network",
        "none",
        "--volumes-from",
        server,
        "--user",
        "1000:1000",
        "--cap-drop",
        "ALL",
        "--security-opt",
        "no-new-privileges",
        "--entrypoint",
        "tar",
        immich,
        "-C",
        "/data",
        ...args,
      ],
      options
    );
  const prepareDatabase = Effect.gen(function* prepareDatabaseProgram() {
    yield* Fiber.join(postgresPull);
    const db = yield* database;
    yield* run(
      ["exec", "-i", db, ...psql("postgres"), "-v", "ON_ERROR_STOP=1"],
      {
        stdin: EXTENSIONS_SQL,
      }
    );
    return db;
  });
  const [db, server] = yield* Effect.all([prepareDatabase, services], {
    concurrency: "unbounded",
  });
  yield* exercise(server, "control");
  yield* quiet(["stop", server]);
  yield* policy(db, "disable-links");
  // Copy only synthetic cards. docker cp assigns root ownership in the container.
  yield* Fiber.join(generateCards);
  yield* run(["cp", cards, `${server}:/tmp/`]);
  yield* exercise(server, "restricted");
  yield* policy(db, "check-links");

  // Freeze both sides at the same point. Keep expected IDs outside the backup.
  const expected = path.join(work, "expected.json");
  const dump = path.join(work, "db.dump");
  const archive = path.join(work, "media.tar");
  yield* quiet(["stop", server]);
  yield* Effect.all(
    [
      run(["cp", `${server}:/tmp/expected.json`, expected]),
      run(
        ["exec", db, "pg_dump", "-U", "postgres", "-Fc", "-Z", "0", "immich"],
        {
          stdout: { file: dump },
        }
      ),
      media(server, ["-cf", "-", "."], { stdout: { file: archive } }),
    ],
    { concurrency: "unbounded", discard: true }
  );
  yield* removeStack;

  // Restore ownership and privileges from the dump. Never reapply the link
  // restriction here, since that would conceal permissions lost in recovery.
  const restoredDb = yield* database;
  yield* run(
    [
      "exec",
      "-i",
      restoredDb,
      "sh",
      "-c",
      "umask 077; cat > /tmp/db.dump && pg_restore -U postgres --jobs=2 --exit-on-error -d immich /tmp/db.dump",
    ],
    { stdin: fs.stream(dump) }
  );
  yield* policy(restoredDb, "check-links");
  const restored = yield* services;
  yield* Effect.all(
    [
      media(restored, ["-xf", "-"], { stdin: fs.stream(archive) }),
      run(["cp", cards, `${restored}:/tmp/`]),
      run(["cp", expected, `${restored}:/tmp/expected.json`]),
    ],
    { concurrency: "unbounded", discard: true }
  );
  yield* exercise(restored, "restored");
  yield* policy(restoredDb, "check-links");
  yield* Effect.sync(() => {
    process.stdout.write(
      "Fresh Photos stack verified from database and media archives\n"
    );
  });
});

program.pipe(
  Effect.scoped,
  Effect.provide(NodeServices.layer),
  NodeRuntime.runMain
);
