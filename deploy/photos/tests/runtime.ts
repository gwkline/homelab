// Disposable Docker host only. No published ports, cluster access or real accounts.
import { createHash, randomBytes } from "node:crypto";

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Data, Effect, Fiber, FileSystem, Path, Stream } from "effect";
import { ChildProcess } from "effect/process";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import { isMain } from "../../../apps/photos/src/cli.ts";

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
const PING = "curl -fsS --max-time 1 http://127.0.0.1:2283/api/server/ping";
const PERMANENT_PULL_ERROR =
  /\b(?:manifest unknown|not found|unauthorized|denied|authentication required)\b/iu;
const TRANSIENT_PULL_ERROR =
  /\b(?:retry-after|429|toomanyrequests|rate limit|error from registry|timeout|timed out|eof|connection reset|temporary failure|502|503|504)\b/iu;

interface RunOptions {
  readonly command?: string;
  readonly stderr?: "ignore" | "inherit" | "capture";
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

const pidIsRunning = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

const executeCommand = (
  args: readonly string[],
  options: RunOptions,
  env: Readonly<Record<string, string>>
) =>
  Effect.scoped(
    Effect.gen(function* execProgram() {
      const fs = yield* FileSystem.FileSystem;
      const spawner = yield* ChildProcessSpawner;
      const {
        command = "docker",
        stderr = "inherit",
        stdin,
        stdout = "inherit",
      } = options;
      const handle = yield* spawner.spawn(
        ChildProcess.make(command, [...args], {
          env,
          extendEnv: true,
          stderr: stderr === "capture" ? "pipe" : stderr,
          stdin:
            typeof stdin === "string"
              ? Stream.encodeText(Stream.make(stdin))
              : ((stdin as Stream.Stream<Uint8Array> | undefined) ?? "ignore"),
          stdout:
            typeof stdout === "string" && stdout !== "capture"
              ? stdout
              : "pipe",
        })
      );
      const readOutput = () => {
        if (stdout === "capture") {
          return handle.stdout.pipe(Stream.decodeText, Stream.mkString);
        }
        if (typeof stdout === "string") {
          return Effect.succeed("");
        }
        return Stream.run(handle.stdout, fs.sink(stdout.file)).pipe(
          Effect.as("")
        );
      };
      const [output, error, code] = yield* Effect.all(
        [
          readOutput(),
          stderr === "capture"
            ? handle.stderr.pipe(Stream.decodeText, Stream.mkString)
            : Effect.succeed(""),
          handle.exitCode,
        ],
        { concurrency: "unbounded" }
      );
      return { code, error: error.trim(), output: output.trim() };
    })
  );

export type RuntimeCommand = typeof executeCommand;

interface RuntimeOptions {
  readonly execute?: RuntimeCommand;
  readonly prefetchDirectory?: string;
  readonly pullRetryBaseMs?: number;
  readonly writeOutput?: (output: string) => void;
}

export const verifyRuntime = Effect.fnUntraced(function* verifyRuntime({
  execute = executeCommand,
  prefetchDirectory = process.env.PHOTOS_PREFETCH_DIR,
  pullRetryBaseMs = Number(process.env.PHOTOS_PULL_RETRY_BASE_MS ?? 1000),
  writeOutput = (output) => process.stdout.write(output),
}: RuntimeOptions = {}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const started = performance.now();
  const timings = new Map<string, number>();
  const timed = <A, E, R>(name: string, effect: Effect.Effect<A, E, R>) =>
    Effect.suspend(() => {
      const start = performance.now();
      return effect.pipe(
        Effect.ensuring(
          Effect.sync(() => {
            timings.set(name, performance.now() - start);
          })
        )
      );
    });
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      timings.set("total", performance.now() - started);
      const phases = Array.from(
        timings,
        ([name, ms]) => `${name}=${(ms / 1000).toFixed(2)}s`
      );
      writeOutput(`Photos runtime timings: ${phases.join(", ")}\n`);
    })
  );
  // Generated credentials reach docker through the environment, never argv.
  const env: Record<string, string> = {};
  const exec = (args: readonly string[], options: RunOptions = {}) =>
    execute(args, options, env);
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
      { concurrency: "unbounded", discard: true }
    )
  );
  yield* Effect.addFinalizer(() =>
    timed("cleanup", Effect.ignore(removeStack))
  );
  const work = yield* fs.makeTempDirectoryScoped();

  const waitForPrefetch = Effect.fnUntraced(function* waitForPrefetchProgram(
    reference: string
  ) {
    if (prefetchDirectory === undefined) {
      return;
    }
    const pidFile = path.join(prefetchDirectory, reference.slice(-64));
    const pid = Number(
      yield* fs.readFileString(pidFile).pipe(Effect.orElseSucceed(() => ""))
    );
    if (!Number.isSafeInteger(pid) || pid <= 1) {
      return;
    }
    const deadline = performance.now() + 60_000;
    while (performance.now() < deadline && (yield* fs.exists(pidFile))) {
      if (!pidIsRunning(pid)) {
        return;
      }
      yield* Effect.sleep("100 millis");
    }
  });

  const pull = Effect.fnUntraced(function* pullProgram(reference: string) {
    yield* waitForPrefetch(reference);
    const cached = yield* exec(["image", "inspect", reference], {
      stderr: "ignore",
      stdout: "ignore",
    });
    if (cached.code === 0) {
      return;
    }
    for (let attempt = 0; ; attempt += 1) {
      const { code, error } = yield* exec(["pull", "-q", reference], {
        stderr: "capture",
        stdout: "ignore",
      });
      if (code === 0) {
        return;
      }
      if (
        attempt === 3 ||
        PERMANENT_PULL_ERROR.test(error) ||
        !TRANSIENT_PULL_ERROR.test(error)
      ) {
        const detail = error.replaceAll(/\s+/gu, " ").slice(0, 500);
        return yield* new RuntimeFailure({
          message: `docker pull ${reference} exited with code ${code}${detail ? `: ${detail}` : ""}`,
        });
      }
      yield* Effect.sleep(pullRetryBaseMs * 2 ** attempt);
    }
  });
  const immichPull = yield* Effect.forkScoped(
    timed("immich image", pull(immich))
  );
  const postgresPull = yield* Effect.forkScoped(
    timed("postgres image", pull(postgres))
  );
  const valkeyPull = yield* Effect.forkScoped(
    timed("valkey image", pull(valkey))
  );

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

  const sharing = path.join(work, "sharing.mjs");
  const bundleSharing = yield* timed(
    "sharing bundle",
    run(
      [
        "build",
        "--target=node",
        "--outfile",
        sharing,
        path.join(photos, "tests/sharing.ts"),
      ],
      { command: "bun", stdout: "ignore" }
    ).pipe(Effect.andThen(fs.chmod(sharing, 0o644)))
  ).pipe(Effect.forkScoped);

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
        Fiber.join(bundleSharing).pipe(
          Effect.andThen(run(["cp", sharing, `${server}:/tmp/sharing.mjs`]))
        ),
        // Keep normal metadata-worker bootstrap without importing world data.
        run([
          "cp",
          `${path.join(photos, "tests/geodata")}/.`,
          `${server}:/build/geodata/`,
        ]),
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
      yield* timed(
        `${phase} startup`,
        quiet(["start", server]).pipe(
          Effect.andThen(ready(server, "Immich", PING))
        )
      );
      yield* timed(
        `${phase} sharing`,
        run([
          "exec",
          "-e",
          "account",
          "-e",
          "member_a",
          "-e",
          "member_b",
          server,
          "node",
          "/tmp/sharing.mjs",
          phase,
        ])
      );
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
    const db = yield* timed("postgres init", database);
    yield* run(
      ["exec", "-i", db, ...psql("postgres"), "-v", "ON_ERROR_STOP=1"],
      {
        stdin: EXTENSIONS_SQL,
      }
    );
    return db;
  });
  const [db, server] = yield* Effect.all(
    [prepareDatabase, timed("original services", services)],
    { concurrency: "unbounded" }
  );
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
  yield* timed(
    "backup",
    Effect.all(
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
    )
  );
  yield* timed("original teardown", removeStack);

  // Restore ownership and privileges from the dump. Never reapply the link
  // restriction here, since that would conceal permissions lost in recovery.
  const restoreDatabase = Effect.gen(function* restoreDatabaseProgram() {
    const restoredDb = yield* timed("restored postgres init", database);
    yield* timed(
      "pg_restore",
      run(
        [
          "exec",
          "-i",
          restoredDb,
          "sh",
          "-c",
          "umask 077; cat > /tmp/db.dump && pg_restore -U postgres --jobs=2 --exit-on-error -d immich /tmp/db.dump",
        ],
        { stdin: fs.stream(dump) }
      )
    );
    yield* policy(restoredDb, "check-links");
    return restoredDb;
  });
  const restoreFiles = Effect.gen(function* restoreFilesProgram() {
    const restored = yield* services;
    yield* Effect.all(
      [
        media(restored, ["-xf", "-"], { stdin: fs.stream(archive) }),
        run(["cp", cards, `${restored}:/tmp/`]),
        run(["cp", expected, `${restored}:/tmp/expected.json`]),
      ],
      { concurrency: "unbounded", discard: true }
    );
    return restored;
  });
  const [restoredDb, restored] = yield* Effect.all(
    [
      timed("database recovery", restoreDatabase),
      timed("services and media recovery", restoreFiles),
    ],
    { concurrency: "unbounded" }
  );
  yield* exercise(restored, "restored");
  yield* policy(restoredDb, "check-links");
  yield* Effect.sync(() => {
    writeOutput(
      "Fresh Photos stack verified from database and media archives\n"
    );
  });
});

if (isMain(import.meta.url, import.meta.main)) {
  verifyRuntime().pipe(
    Effect.scoped,
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain
  );
}
