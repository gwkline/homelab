import { realpathSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

import { NodeServices } from "@effect/platform-node";
import {
  Console,
  Data,
  Effect,
  FileSystem,
  Option,
  Schema,
  Stream,
} from "effect";
import { ChildProcess } from "effect/process";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

const profiles = [
  ["cri-containerd-t3.apparmor", "/etc/apparmor.d/cri-containerd-t3"],
  [
    "chrome-sandbox-seccomp.json",
    "/var/lib/kubelet/seccomp/chrome-sandbox-seccomp.json",
  ],
  ["99-t3-userns.conf", "/etc/sysctl.d/99-t3-userns.conf"],
] as const;

const decodeJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Json)
);
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

class InstallError extends Data.TaggedError("InstallError")<{
  readonly message: string;
  readonly status: number;
}> {}

const refusal = (message: string) => new InstallError({ message, status: 1 });

const readJson = Effect.fnUntraced(function* readJsonFile(
  fs: FileSystem.FileSystem,
  file: string
) {
  const bytes = yield* fs.readFile(file);
  const text = yield* Effect.try({
    catch: () => refusal(`invalid UTF-8: ${file}`),
    try: () => utf8.decode(bytes),
  });
  return yield* decodeJson(text);
});

const checkExisting = Effect.fnUntraced(function* checkExistingProfile(
  fs: FileSystem.FileSystem,
  source: string,
  target: string
) {
  const existing = yield* fs.lstat(target).pipe(
    Effect.asSome,
    Effect.catchIf(
      (error) => error.reason._tag === "NotFound",
      () => Effect.succeedNone
    ),
    Effect.mapError(() => refusal(`cannot inspect profile path: ${target}`))
  );
  if (Option.isNone(existing)) {
    return;
  }
  if (existing.value.type === "SymbolicLink") {
    return yield* refusal(`profile path is a symlink: ${target}`);
  }
  const matches = yield* Effect.gen(function* compareFiles() {
    if (target.endsWith(".json")) {
      return isDeepStrictEqual(
        yield* readJson(fs, source),
        yield* readJson(fs, target)
      );
    }
    return Buffer.from(yield* fs.readFile(source)).equals(
      yield* fs.readFile(target)
    );
  }).pipe(Effect.orElseSucceed(() => false));
  if (!matches) {
    return yield* refusal(`existing profile differs: ${target}`);
  }
});

const hostname = Effect.fnUntraced(function* readHostname() {
  const spawner = yield* ChildProcessSpawner;
  const handle = yield* spawner.spawn(
    ChildProcess.make("hostname", ["-s"], { stderr: "inherit" })
  );
  const { code, name } = yield* Effect.all(
    {
      code: handle.exitCode,
      name: Stream.mkString(Stream.decodeText(handle.stdout)),
    },
    { concurrency: "unbounded" }
  );
  return code === 0 ? name.replace(/\n+$/u, "") : "";
}, Effect.scoped);

const runCommand = Effect.fnUntraced(function* runHostCommand(
  command: string,
  args: readonly string[]
) {
  const spawner = yield* ChildProcessSpawner;
  const status = yield* spawner
    .exitCode(
      ChildProcess.make(command, args, {
        stderr: "inherit",
        stdin: "inherit",
        stdout: "inherit",
      })
    )
    .pipe(
      Effect.mapError((error) => {
        let exitStatus = 1;
        switch (error.reason._tag) {
          case "NotFound": {
            exitStatus = 127;
            break;
          }
          case "PermissionDenied": {
            exitStatus = 126;
            break;
          }
          default: {
            break;
          }
        }
        return new InstallError({
          message: `cannot run ${command}`,
          status: exitStatus,
        });
      })
    );
  if (status !== 0) {
    return yield* new InstallError({ message: "", status });
  }
  return yield* Effect.void;
});

export const installProfiles = Effect.fnUntraced(
  function* installDesktopProfiles(
    sourceDir: string,
    uid: number | undefined,
    {
      targetRoot = "/",
      shortHostname = hostname,
      run = runCommand,
    }: {
      readonly targetRoot?: string;
      readonly shortHostname?: () => Effect.Effect<
        string,
        unknown,
        ChildProcessSpawner
      >;
      readonly run?: typeof runCommand;
    } = {}
  ) {
    if (uid !== 0) {
      return yield* refusal("run as root");
    }
    const name = yield* shortHostname().pipe(Effect.orElseSucceed(() => ""));
    if (name !== "gkline-desktop") {
      return yield* refusal("wrong node");
    }

    const fs = yield* FileSystem.FileSystem;
    for (const [source, target] of profiles) {
      yield* checkExisting(
        fs,
        path.join(sourceDir, source),
        path.join(targetRoot, target)
      );
    }
    for (const [source, target] of profiles) {
      yield* run("install", [
        "-D",
        "-m",
        "0644",
        path.join(sourceDir, source),
        path.join(targetRoot, target),
      ]);
    }
    yield* run("apparmor_parser", [
      "-r",
      path.join(targetRoot, profiles[0][1]),
    ]);
    yield* run("sysctl", [
      "-w",
      "kernel.apparmor_restrict_unprivileged_userns=0",
    ]);
    yield* Console.log("Personal desktop browser sandbox profiles installed");
  }
);

const [, entry] = process.argv;
if (
  entry !== undefined &&
  import.meta.url === pathToFileURL(realpathSync(entry)).href
) {
  process.exitCode = await Effect.runPromise(
    installProfiles(import.meta.dirname, process.geteuid?.()).pipe(
      Effect.as(0),
      Effect.catch((error) =>
        error.message === ""
          ? Effect.succeed(error.status)
          : Effect.as(Console.error(error.message), error.status)
      ),
      Effect.provide(NodeServices.layer)
    )
  );
}
