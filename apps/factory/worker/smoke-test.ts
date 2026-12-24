import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { access } from "node:fs/promises";
import path from "node:path";

import { Console, Effect, FileSystem, Schema, Stream } from "effect";
import { ChildProcess } from "effect/process";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

const required = [
  "git",
  "ssh",
  "node",
  "npm",
  "gh",
  "cargo",
  "codex",
  "claude",
  "opencode",
  "cursor-agent",
  "python3",
  "dash",
];
const privileged = ["podman", "newuidmap", "newgidmap"];
const entrypoint = "/usr/local/bin/entrypoint";
const prepare = "/usr/local/bin/prepare";
const skillsSync = "/usr/local/lib/skills-sync/main.mjs";
const protectedPaths = [
  entrypoint,
  prepare,
  "/usr/local/bin/smoke-test",
  "/usr/local/lib/skills-lib.sh",
  skillsSync,
  "/usr/local/lib/skills-sync",
  "/usr/local/bin",
  "/usr/local/lib",
];
const versions = [
  "git",
  "ssh",
  "node",
  "gh",
  "cargo",
  "python3",
  "codex",
  "claude",
  "opencode",
  "cursor-agent",
];
const decodeManifest = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      content_sha256: Schema.String,
      name: Schema.NonEmptyString,
      pinned: Schema.Boolean,
      version: Schema.NonEmptyString,
    })
  )
);

const failure = (message: string) => new Error(message);

interface Invocation {
  readonly command: string;
  readonly args: readonly string[];
  readonly capture?: "stdout" | "both";
  readonly env?: Record<string, string | undefined>;
}

interface SmokeDependencies {
  readonly executable: (file: string) => Effect.Effect<boolean>;
  readonly run: (invocation: Invocation) => Effect.Effect<
    {
      readonly exitCode: number;
      readonly stdout: string;
      readonly stderr: string;
    },
    Error
  >;
  readonly uid: number | undefined;
}

const collect = (bytes: Stream.Stream<Uint8Array, Error>) =>
  bytes.pipe(
    Stream.decodeText(),
    Stream.runFold(
      () => "",
      (text, chunk) => text + chunk
    )
  );

export const smokeDependencies = Effect.gen(function* loadSmokeDependencies() {
  const spawner = yield* ChildProcessSpawner;
  return {
    executable: (file) =>
      Effect.tryPromise(() => access(file, constants.X_OK)).pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false)
      ),
    run: (spec) =>
      Effect.scoped(
        Effect.gen(function* runChild() {
          const child = yield* spawner.spawn(
            ChildProcess.make(spec.command, spec.args, {
              env: spec.env,
              extendEnv: true,
              stderr: spec.capture === "both" ? "pipe" : "ignore",
              stdin: "ignore",
              stdout: spec.capture ? "pipe" : "ignore",
            })
          );
          return yield* Effect.all(
            {
              exitCode: child.exitCode,
              stderr:
                spec.capture === "both"
                  ? collect(child.stderr)
                  : Effect.succeed(""),
              stdout: spec.capture ? collect(child.stdout) : Effect.succeed(""),
            },
            { concurrency: "unbounded" }
          );
        })
      ).pipe(Effect.mapError(() => failure(`could not run ${spec.command}`))),
    uid: process.getuid?.(),
  } satisfies SmokeDependencies;
});

const onPath = Effect.fnUntraced(function* findExecutable(
  name: string,
  searchPath: string | undefined,
  fs: FileSystem.FileSystem,
  deps: SmokeDependencies
) {
  for (const dir of (searchPath ?? "/usr/bin:/bin").split(path.delimiter)) {
    const candidate = path.resolve(dir, name);
    const info = yield* fs.stat(candidate).pipe(Effect.option);
    if (
      info._tag === "Some" &&
      info.value.type === "File" &&
      (yield* deps.executable(candidate))
    ) {
      return true;
    }
  }
  return false;
});

const checkSkills = Effect.fnUntraced(function* verifySkillManifest(
  dir: string,
  fs: FileSystem.FileSystem
) {
  const manifest = yield* fs
    .readFileString(path.join(dir, "manifest.json"))
    .pipe(
      Effect.flatMap(decodeManifest),
      Effect.mapError(() => failure("skills manifest missing or invalid"))
    );
  if (!manifest.pinned) {
    return yield* Effect.fail(failure("skills are not pinned"));
  }
  const skill = path.join(dir, manifest.name, "SKILL.md");
  const info = yield* fs.stat(skill).pipe(Effect.option);
  if (info._tag === "None" || info.value.type !== "File") {
    return yield* Effect.fail(failure(`missing skill file: ${skill}`));
  }
  const bytes = yield* fs.readFile(skill);
  const sha = createHash("sha256").update(bytes).digest("hex");
  if (sha !== manifest.content_sha256) {
    return yield* Effect.fail(
      failure(`pinned sha mismatch: ${sha} != ${manifest.content_sha256}`)
    );
  }
  yield* Console.log(
    `skills: ${manifest.name}@${manifest.version} sha256 verified`
  );
});

const checkOpenCode = Effect.fnUntraced(function* verifyOpenCodeConfig(
  fs: FileSystem.FileSystem,
  deps: SmokeDependencies
) {
  const home = yield* fs.makeTempDirectoryScoped({ prefix: "worker-smoke-" });
  yield* deps.run({
    args: [],
    command: entrypoint,
    env: {
      HOME: home,
      OPENCODE_AUTH_B64: Buffer.from(
        '{"openrouter":{"key":"sk-smoke"}}'
      ).toString("base64"),
      OUT_DIR: path.join(home, "out"),
      TASK_DIR: path.join(home, "task"),
      WORK_DIR: path.join(home, "work"),
    },
  });
  yield* fs
    .readFileString(path.join(home, ".config/opencode/opencode.jsonc"))
    .pipe(
      Effect.flatMap((text) => Effect.try(() => JSON.parse(text))),
      Effect.mapError(() =>
        failure("entrypoint did not write a valid OpenCode config")
      )
    );
}, Effect.scoped);

const checkToolchain = Effect.fnUntraced(function* verifyToolchain(
  searchPath: string | undefined,
  fs: FileSystem.FileSystem,
  deps: SmokeDependencies
) {
  for (const name of required) {
    if (!(yield* onPath(name, searchPath, fs, deps))) {
      return yield* Effect.fail(failure(`missing advertised binary: ${name}`));
    }
  }
  for (const name of versions) {
    const ssh = name === "ssh";
    const result = yield* deps.run(
      ssh
        ? { args: ["-V"], capture: "both", command: name }
        : { args: ["--version"], command: name }
    );
    if (
      result.exitCode !== 0 ||
      (ssh && !`${result.stdout}${result.stderr}`.includes("OpenSSH"))
    ) {
      return yield* Effect.fail(
        failure(ssh ? "ssh client broken" : `${name} --version failed`)
      );
    }
  }
});

const checkImage = Effect.fnUntraced(function* verifyImagePermissions(
  searchPath: string | undefined,
  fs: FileSystem.FileSystem,
  deps: SmokeDependencies
) {
  if (deps.uid !== 1000) {
    return yield* Effect.fail(
      failure(`image runs as uid ${deps.uid}, expected 1000 (non-root)`)
    );
  }
  for (const name of privileged) {
    if (yield* onPath(name, searchPath, fs, deps)) {
      return yield* Effect.fail(
        failure(`unexpected privileged tooling: ${name}`)
      );
    }
  }
  const { stdout: privilegedFiles } = yield* deps.run({
    args: ["/", "-xdev", "-type", "f", "-perm", "/6000"],
    capture: "stdout",
    command: "find",
  });
  if (privilegedFiles.trim()) {
    return yield* Effect.fail(
      failure(
        `setuid/setgid files present: ${privilegedFiles.trimEnd().replaceAll("\n", " ")}`
      )
    );
  }
  for (const file of protectedPaths) {
    const { uid } = yield* fs.stat(file);
    if (uid._tag === "None" || uid.value !== 0) {
      return yield* Effect.fail(failure(`not owned by root: ${file}`));
    }
    const writable = yield* fs.access(file, { writable: true }).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false)
    );
    if (writable) {
      return yield* Effect.fail(failure(`writable by uid 1000: ${file}`));
    }
  }
  if (!(yield* deps.executable(skillsSync))) {
    return yield* Effect.fail(
      failure("skills-sync bundle missing or not executable")
    );
  }
});

export const runSmokeTest = Effect.fnUntraced(
  function* verifyWorkerCapabilities(
    env: NodeJS.ProcessEnv,
    deps: SmokeDependencies
  ) {
    const fs = yield* FileSystem.FileSystem;
    yield* checkToolchain(env.PATH, fs, deps);
    yield* checkImage(env.PATH, fs, deps);
    yield* checkSkills(
      env.FACTORY_SKILLS_DIR || "/usr/local/share/worker/skills",
      fs
    );
    const brief = yield* fs
      .stat("/usr/local/share/worker/brief.schema.json")
      .pipe(Effect.option);
    if (brief._tag === "None" || brief.value.size === 0n) {
      return yield* Effect.fail(failure("brief.schema.json missing"));
    }
    yield* checkOpenCode(fs, deps);
    if (!(yield* deps.executable(prepare))) {
      return yield* Effect.fail(
        failure("prepare (initContainer clone step) missing")
      );
    }
    const pidEnv = yield* fs.readFileString("/proc/1/environ");
    if (
      pidEnv
        .split("\0")
        .some(
          (entry) =>
            entry.startsWith("GH_TOKEN=") || entry.startsWith("GITHUB_TOKEN=")
        )
    ) {
      return yield* Effect.fail(failure("GitHub token in PID 1 environment"));
    }
    yield* Console.log(
      "SMOKE OK: all advertised CLIs, non-root user, no setuid/setgid, pinned skills verified"
    );
  }
);
