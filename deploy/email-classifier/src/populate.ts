import { expectSuccess, Process } from "@homelab/process";
import { Console, Data, Effect, FileSystem } from "effect";
import { Command, Flag } from "effect/cli";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

const pod = "email-classifier-populate";
const namespaceArgs = ["-n", "email-agent"];
const archive = "/state/incoming/model.tgz";
const artifacts = "/state/ec-home/artifacts";
const pip = "/state/venv/bin/pip";
const installTimeout = 30 * 60 * 1000;

class PopulateError extends Data.TaggedError("PopulateError")<{
  readonly message: string;
}> {}

export const uploadArchive = Effect.fnUntraced(function* uploadArchive(
  path: string,
  size: bigint
) {
  const fs = yield* FileSystem.FileSystem;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const command = ChildProcess.make(
    "kubectl",
    [
      ...namespaceArgs,
      "exec",
      "-i",
      pod,
      "--",
      "python3",
      "-c",
      [
        "import os, shutil, sys",
        "path, size = sys.argv[1:]",
        "with open(path + '.part', 'wb') as output:",
        "    shutil.copyfileobj(sys.stdin.buffer, output)",
        "    if output.tell() != int(size):",
        "        sys.exit('incomplete model archive')",
        "os.replace(path + '.part', path)",
      ].join("\n"),
      archive,
      String(size),
    ],
    {
      extendEnv: true,
      stderr: "inherit",
      stdin: fs.stream(path),
      stdout: "ignore",
    }
  );
  const exitCode = yield* spawner.exitCode(command).pipe(
    Effect.timeoutOrElse({
      duration: "1 hour",
      orElse: () =>
        Effect.fail(new PopulateError({ message: "Model upload timed out" })),
    })
  );
  if (exitCode !== 0) {
    return yield* new PopulateError({
      message: `Model upload exited with code ${exitCode}`,
    });
  }
});

export const populate = Effect.fnUntraced(function* populate<E, R>(
  model: string,
  upload: (path: string, size: bigint) => Effect.Effect<void, E, R>
) {
  const fs = yield* FileSystem.FileSystem;
  const { type, size } = yield* fs.stat(model);
  if (type !== "File" || size === 0n) {
    return yield* new PopulateError({
      message: "--model must be a non-empty archive file",
    });
  }

  const process = yield* Process;
  const run = (args: readonly string[], timeoutMs?: number) =>
    process
      .run({ args: [...namespaceArgs, ...args], command: "kubectl", timeoutMs })
      .pipe(Effect.flatMap(expectSuccess));
  const exec = (args: readonly string[], timeoutMs?: number) =>
    run(["exec", pod, "--", ...args], timeoutMs);

  yield* Console.log("Waiting for the populate pod");
  yield* run(
    ["wait", "--for=condition=Ready", `pod/${pod}`, "--timeout=5m"],
    310_000
  );
  yield* Console.log("Building the classifier venv");
  yield* exec(["mkdir", "-p", "/state/incoming"]);
  yield* exec(["python3", "-m", "venv", "/state/venv"]);
  yield* exec(
    [pip, "install", "--no-cache-dir", "--upgrade", "pip"],
    installTimeout
  );
  yield* exec(
    [
      pip,
      "install",
      "--no-cache-dir",
      "torch",
      "--index-url",
      "https://download.pytorch.org/whl/cpu",
    ],
    installTimeout
  );
  yield* exec(
    [pip, "install", "--no-cache-dir", "-r", "/scripts/requirements.txt"],
    installTimeout
  );

  yield* Console.log("Venv ready; uploading model.tgz");
  yield* upload(model, size);
  yield* exec(["mkdir", "-p", artifacts]);
  yield* exec(["tar", "-xzf", archive, "-C", artifacts], installTimeout);
  yield* exec(["rm", "-f", archive]);
  const { stdout } = yield* exec([
    "/state/venv/bin/python",
    "-c",
    'import joblib; bundle = joblib.load("/state/ec-home/artifacts/model/model.joblib"); print("model loaded:", bundle["version"])',
  ]);
  yield* Console.log(stdout.trimEnd());
  yield* Console.log("POPULATE_DONE");
});

export const populateCli = Command.make(
  "populate",
  {
    model: Flag.String("model").pipe(
      Flag.withDescription("Path to the trusted model.tgz archive")
    ),
  },
  ({ model }) => populate(model, uploadArchive)
).pipe(Command.run({ version: "0.1.0" }));
