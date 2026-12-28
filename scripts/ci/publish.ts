import { constants } from "node:os";
import path from "node:path";

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import type { PlatformError } from "effect";
import { Console, Effect, FileSystem, Schema, Stream } from "effect";
import { ChildProcess } from "effect/process";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import { isMain, setExitCode } from "./gate-cli.ts";

const imagesJson = Schema.fromJsonString(
  Schema.Array(Schema.Struct({ name: Schema.String }))
);
const quote = Schema.encodeSync(Schema.fromJsonString(Schema.String));
const signals: Readonly<Record<string, number>> = { ...constants.signals };

const stripTrailingNewlines = (text: string) => text.replace(/\n+$/u, "");

interface CommandOptions {
  readonly tufRoot?: string;
  readonly captureStdout?: boolean;
  readonly outputFile?: string;
}

const spawnExitCode = (reason: string) => {
  if (reason === "NotFound") {
    return 127;
  }
  return reason === "PermissionDenied" ? 126 : 1;
};

const runCommand = Effect.fnUntraced(function* runCommand(
  binary: string,
  args: readonly string[],
  options: CommandOptions
) {
  const fs = yield* FileSystem.FileSystem;
  const spawner = yield* ChildProcessSpawner;
  const outputFile = options.outputFile
    ? yield* fs.open(options.outputFile, { flag: "w" })
    : undefined;
  const child = yield* spawner
    .spawn(
      ChildProcess.make(binary, [...args], {
        env: options.tufRoot ? { TUF_ROOT: options.tufRoot } : undefined,
        extendEnv: true,
        stderr: "pipe",
        stdin: "ignore",
        stdout: "pipe",
      })
    )
    .pipe(
      Effect.mapError((error) => ({
        exitCode: spawnExitCode(error.reason._tag),
        output: `${error.message}\n`,
      }))
    );
  const separate = options.captureStdout || outputFile !== undefined;
  let stdout: Effect.Effect<string, PlatformError.PlatformError> =
    Effect.succeed("");
  if (outputFile) {
    stdout = child.stdout.pipe(
      Stream.runForEach((chunk) => outputFile.writeAll(chunk)),
      Effect.as("")
    );
  } else if (options.captureStdout) {
    stdout = child.stdout.pipe(Stream.decodeText(), Stream.mkString);
  }
  const { output, status, captured } = yield* Effect.all(
    {
      captured: stdout,
      output: (separate ? child.stderr : child.all).pipe(
        Stream.decodeText(),
        Stream.mkString
      ),
      status: child.exitStatus,
    },
    { concurrency: "unbounded" }
  );
  const exitCode =
    status._tag === "Exited"
      ? status.code
      : 128 + (signals[status.signal] ?? 0);
  return { exitCode, output, stdout: captured };
}, Effect.scoped);

const execute = Effect.fnUntraced(function* execute(
  dryRun: boolean,
  binary: string,
  args: readonly string[],
  options: CommandOptions = {}
) {
  if (dryRun) {
    const env = options.tufRoot ? `TUF_ROOT=${quote(options.tufRoot)} ` : "";
    const redirect = options.outputFile
      ? ` > ${quote(options.outputFile)}`
      : "";
    return {
      exitCode: 0,
      output: `[dry-run] ${env}${binary} ${args.map((arg) => quote(arg)).join(" ")}${redirect}\n`,
      stdout: "",
    };
  }
  return yield* runCommand(binary, args, options).pipe(
    Effect.catch((error) =>
      Effect.succeed({
        exitCode: "exitCode" in error ? error.exitCode : 1,
        output: "output" in error ? error.output : `${error.message}\n`,
        stdout: "",
      })
    )
  );
});

interface StagedImage {
  readonly name: string;
  readonly image: string;
  readonly tufRoot: string;
  readonly digestFile: string;
  readonly provenance: string;
}

const signImage = Effect.fnUntraced(function* signImage(
  image: StagedImage,
  seed: string,
  dryRun: boolean
) {
  const fs = yield* FileSystem.FileSystem;
  const copy = yield* execute(dryRun, "cp", ["-R", seed, image.tufRoot]);
  if (copy.exitCode !== 0) {
    return { ...image, ...copy, ref: "" };
  }
  const info = yield* fs.stat(image.digestFile).pipe(Effect.option);
  if (info._tag === "None" || info.value.type !== "File") {
    return {
      ...image,
      exitCode: 1,
      output: `${copy.output}::error::missing staged digest for ${image.name}\n`,
      ref: "",
    };
  }
  const read = yield* fs.readFileString(image.digestFile).pipe(Effect.result);
  if (read._tag === "Failure") {
    return {
      ...image,
      exitCode: 1,
      output: `${copy.output}${read.failure.message}\n`,
      ref: "",
    };
  }
  const digest = stripTrailingNewlines(read.success);
  if (!/^sha256:[0-9a-f]{64}$/u.test(digest)) {
    return {
      ...image,
      exitCode: 1,
      output: `${copy.output}::error::invalid staged digest for ${image.name}: ${digest}\n`,
      ref: "",
    };
  }
  const ref = `${image.image}@${digest}`;
  const sign = yield* execute(dryRun, "cosign", ["sign", "--yes", ref], {
    tufRoot: image.tufRoot,
  });
  return {
    ...image,
    exitCode: sign.exitCode,
    output: copy.output + sign.output,
    ref,
  };
});

const releaseImage = Effect.fnUntraced(function* releaseImage(
  signed: StagedImage & { readonly ref: string; readonly output: string },
  sha: string,
  latest: boolean,
  dryRun: boolean
) {
  const tags = ["--tag", `${signed.image}:sha-${sha.slice(0, 7)}`];
  if (latest) {
    tags.push("--tag", `${signed.image}:latest`);
  }
  const tag = yield* execute(dryRun, "docker", [
    "buildx",
    "imagetools",
    "create",
    ...tags,
    signed.ref,
  ]);
  let output = signed.output + tag.output;
  if (tag.exitCode !== 0) {
    return { exitCode: tag.exitCode, name: signed.name, output };
  }
  const inspect = yield* execute(
    dryRun,
    "docker",
    [
      "buildx",
      "imagetools",
      "inspect",
      signed.ref,
      "--format",
      "{{ json .Provenance.SLSA }}",
    ],
    { outputFile: signed.provenance }
  );
  output += inspect.output;
  if (inspect.exitCode !== 0) {
    return { exitCode: inspect.exitCode, name: signed.name, output };
  }
  // BuildKit provenance also rides in the signed index. Cosign adds a
  // separately verifiable, Rekor-logged provenance attestation.
  const attest = yield* execute(
    dryRun,
    "cosign",
    [
      "attest",
      "--yes",
      "--type",
      "slsaprovenance1",
      "--predicate",
      signed.provenance,
      signed.ref,
    ],
    { tufRoot: signed.tufRoot }
  );
  return {
    exitCode: attest.exitCode,
    name: signed.name,
    output: output + attest.output,
  };
});

const printOutput = (output: string) =>
  output ? Console.log(output.replace(/\n$/u, "")) : Effect.void;

const printImageLog = Effect.fnUntraced(function* printImageLog(result: {
  readonly name: string;
  readonly output: string;
}) {
  yield* Console.log(`::group::publish ${result.name}`);
  yield* printOutput(result.output);
  yield* Console.log("::endgroup::");
});

const shouldTagLatest = Effect.fnUntraced(function* shouldTagLatest(
  repo: string,
  sha: string,
  dryRun: boolean
) {
  const head = yield* execute(
    dryRun,
    "gh",
    ["api", `repos/${repo}/git/ref/heads/main`, "--jq", ".object.sha"],
    { captureStdout: true }
  );
  yield* printOutput(head.output);
  if (dryRun) {
    yield* Console.log(
      "[dry-run] latest would move only if main head matches GITHUB_SHA"
    );
    return false;
  }
  if (head.exitCode !== 0) {
    yield* Console.log(
      "::notice::could not verify main head; latest stays put"
    );
    return false;
  }
  const headSha = stripTrailingNewlines(head.stdout);
  if (headSha === sha) {
    return true;
  }
  yield* Console.log(
    `::notice::main is at ${headSha}, not ${sha}; latest stays put`
  );
  return false;
});

export const publish = Effect.fn("publish")(function* publish(
  args: readonly string[],
  env: NodeJS.ProcessEnv
) {
  const dryRun = args.includes("--dry-run");
  const parsed = yield* Schema.decodeUnknownEffect(imagesJson)(
    env.IMAGES_JSON
  ).pipe(Effect.result);
  if (parsed._tag === "Failure") {
    yield* Console.log(
      "::error::IMAGES_JSON must be an array of images with names"
    );
    return 1;
  }
  if (parsed.success.length === 0) {
    yield* Console.log("::error::no images to publish");
    return 1;
  }
  const { GITHUB_REPOSITORY: repo, RUNNER_TEMP: temp } = env;
  const sha = env.RELEASE_SHA ?? env.GITHUB_SHA;
  if (
    !(repo && sha && temp) ||
    (env.RELEASE_SHA && !/^[a-f0-9]{40}$/u.test(sha))
  ) {
    yield* Console.log(
      "::error::GITHUB_REPOSITORY, GITHUB_SHA, and RUNNER_TEMP are required"
    );
    return 1;
  }

  const seed = path.join(temp, "tuf-seed");
  const init = yield* execute(dryRun, "cosign", ["initialize"], {
    tufRoot: seed,
  });
  yield* printOutput(init.output);
  if (init.exitCode !== 0) {
    return init.exitCode;
  }
  const results = yield* Effect.forEach(
    parsed.success,
    ({ name }) => {
      const slug = name.replaceAll("/", "-");
      return signImage(
        {
          digestFile: path.join(temp, "staged", `digest-${slug}`, "digest"),
          image: `ghcr.io/${repo}/${name}`,
          name,
          provenance: path.join(temp, `provenance-${slug}.json`),
          tufRoot: path.join(temp, `tuf-${slug}`),
        },
        seed,
        dryRun
      );
    },
    { concurrency: "unbounded" }
  );
  let status = 0;
  const signed = [];
  for (const result of results) {
    if (result.exitCode === 0) {
      signed.push(result);
    } else {
      yield* printImageLog(result);
      yield* Console.log(
        `::error::publish ${result.name} failed during signing (exit ${result.exitCode})`
      );
      status ||= result.exitCode;
    }
  }
  if (signed.length === 0) {
    return status;
  }
  const latest = yield* shouldTagLatest(repo, sha, dryRun);
  const released = yield* Effect.forEach(
    signed,
    (result) => releaseImage(result, sha, latest, dryRun),
    { concurrency: "unbounded" }
  );
  for (const result of released) {
    yield* printImageLog(result);
    if (result.exitCode !== 0) {
      yield* Console.log(
        `::error::publish ${result.name} failed (exit ${result.exitCode})`
      );
      status ||= result.exitCode;
    }
  }
  return status;
});

if (isMain(import.meta.url)) {
  NodeRuntime.runMain(
    publish(process.argv.slice(2), process.env).pipe(
      Effect.provide(NodeServices.layer),
      Effect.flatMap(setExitCode)
    )
  );
}
