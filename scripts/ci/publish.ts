import { constants } from "node:os";
import path from "node:path";

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import type { PlatformError } from "effect";
import { Console, Effect, Fiber, FileSystem, Schema, Stream } from "effect";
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

const validateDigest = Effect.fnUntraced(function* validateDigest(
  image: StagedImage
) {
  const fs = yield* FileSystem.FileSystem;
  const info = yield* fs.stat(image.digestFile).pipe(Effect.option);
  if (info._tag === "None" || info.value.type !== "File") {
    return {
      ...image,
      exitCode: 1,
      output: `::error::missing staged digest for ${image.name}\n`,
      ref: "",
    };
  }
  const read = yield* fs.readFileString(image.digestFile).pipe(Effect.result);
  if (read._tag === "Failure") {
    return {
      ...image,
      exitCode: 1,
      output: `${read.failure.message}\n`,
      ref: "",
    };
  }
  const digest = stripTrailingNewlines(read.success);
  if (!/^sha256:[0-9a-f]{64}$/u.test(digest)) {
    return {
      ...image,
      exitCode: 1,
      output: `::error::invalid staged digest for ${image.name}: ${digest}\n`,
      ref: "",
    };
  }
  return { ...image, exitCode: 0, output: "", ref: `${image.image}@${digest}` };
});

type ValidatedImage = Effect.Success<ReturnType<typeof validateDigest>>;

const signImage = Effect.fnUntraced(function* signImage(
  image: ValidatedImage,
  seed: string,
  dryRun: boolean
) {
  const copy = yield* execute(dryRun, "cp", ["-R", seed, image.tufRoot]);
  if (copy.exitCode !== 0) {
    return copy;
  }
  const sign = yield* execute(dryRun, "cosign", ["sign", "--yes", image.ref], {
    tufRoot: image.tufRoot,
  });
  return { ...sign, output: copy.output + sign.output };
});

const inspectImage = (image: ValidatedImage, dryRun: boolean) =>
  execute(
    dryRun,
    "docker",
    [
      "buildx",
      "imagetools",
      "inspect",
      image.ref,
      "--format",
      "{{ json .Provenance.SLSA }}",
    ],
    { outputFile: image.provenance }
  );

// BuildKit provenance also rides in the signed index. Cosign adds a
// separately verifiable, Rekor-logged provenance attestation.
const attestImage = (image: ValidatedImage, dryRun: boolean) =>
  execute(
    dryRun,
    "cosign",
    [
      "attest",
      "--yes",
      "--type",
      "slsaprovenance1",
      "--predicate",
      image.provenance,
      image.ref,
    ],
    { tufRoot: image.tufRoot }
  );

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

const tagImage = Effect.fnUntraced(function* tagImage(
  image: ValidatedImage,
  sha: string,
  latest: boolean,
  dryRun: boolean
) {
  const tags = ["--tag", `${image.image}:sha-${sha.slice(0, 7)}`];
  if (latest) {
    tags.push("--tag", `${image.image}:latest`);
  }
  return yield* execute(dryRun, "docker", [
    "buildx",
    "imagetools",
    "create",
    ...tags,
    image.ref,
  ]);
});

const publishImage = Effect.fnUntraced(function* publishImage(
  image: ValidatedImage,
  seed: string,
  init: Fiber.Fiber<number>,
  head: Fiber.Fiber<boolean>,
  sha: string,
  dryRun: boolean
) {
  const provenance = yield* inspectImage(image, dryRun).pipe(Effect.forkChild);
  const initExitCode = yield* Fiber.join(init);
  const sign =
    initExitCode === 0
      ? yield* signImage(image, seed, dryRun)
      : { exitCode: initExitCode, output: "" };
  if (sign.exitCode !== 0) {
    return { ...image, ...sign, signingFailed: true };
  }

  const latest = yield* Fiber.join(head);
  const { tag, attestation } = yield* Effect.all(
    {
      attestation: Effect.gen(function* attestWithProvenance() {
        const inspect = yield* Fiber.join(provenance);
        if (inspect.exitCode !== 0) {
          return inspect;
        }
        const attest = yield* attestImage(image, dryRun);
        return { ...attest, output: inspect.output + attest.output };
      }),
      tag: tagImage(image, sha, latest, dryRun),
    },
    { concurrency: "unbounded" }
  );
  return {
    ...image,
    exitCode: tag.exitCode || attestation.exitCode,
    output: sign.output + tag.output + attestation.output,
    signingFailed: false,
  };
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

  const images = yield* Effect.forEach(
    parsed.success,
    ({ name }) => {
      const slug = name.replaceAll("/", "-");
      return validateDigest({
        digestFile: path.join(temp, "staged", `digest-${slug}`, "digest"),
        image: `ghcr.io/${repo}/${name}`,
        name,
        provenance: path.join(temp, `provenance-${slug}.json`),
        tufRoot: path.join(temp, `tuf-${slug}`),
      });
    },
    { concurrency: "unbounded" }
  );

  let results;
  if (images.some(({ exitCode }) => exitCode === 0)) {
    const seed = path.join(temp, "tuf-seed");
    const init = yield* Effect.gen(function* initialize() {
      const result = yield* execute(dryRun, "cosign", ["initialize"], {
        tufRoot: seed,
      });
      yield* printOutput(result.output);
      return result.exitCode;
    }).pipe(Effect.forkChild);
    const lookup = shouldTagLatest(repo, sha, dryRun);
    const head = yield* (
      dryRun ? Fiber.join(init).pipe(Effect.andThen(lookup)) : lookup
    ).pipe(Effect.forkChild);
    results = yield* Effect.forEach(
      images,
      (image) =>
        image.exitCode === 0
          ? publishImage(image, seed, init, head, sha, dryRun)
          : Effect.succeed({ ...image, signingFailed: true }),
      { concurrency: "unbounded" }
    );
    const initExitCode = yield* Fiber.join(init);
    if (initExitCode !== 0) {
      return initExitCode;
    }
    yield* Fiber.join(head);
  } else {
    results = images.map((image) => ({ ...image, signingFailed: true }));
  }

  let signingStatus = 0;
  let releaseStatus = 0;
  for (const result of results) {
    yield* printImageLog(result);
    if (result.exitCode !== 0) {
      const phase = result.signingFailed ? " during signing" : "";
      yield* Console.log(
        `::error::publish ${result.name} failed${phase} (exit ${result.exitCode})`
      );
      if (result.signingFailed) {
        signingStatus ||= result.exitCode;
      } else {
        releaseStatus ||= result.exitCode;
      }
    }
  }
  return signingStatus || releaseStatus;
});

if (isMain(import.meta.url)) {
  NodeRuntime.runMain(
    publish(process.argv.slice(2), process.env).pipe(
      Effect.provide(NodeServices.layer),
      Effect.flatMap(setExitCode)
    )
  );
}
