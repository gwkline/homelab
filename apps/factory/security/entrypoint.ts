#!/usr/bin/env node
import { Buffer } from "node:buffer";
import { realpathSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { ProcessLive } from "@homelab/process/live";
import { Process } from "@homelab/process/process";
import type { PlatformError } from "effect";
import {
  Clock,
  Data,
  DateTime,
  Effect,
  FileSystem,
  Layer,
  Schema,
  Stream,
} from "effect";
import { ChildProcess } from "effect/process";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

class SweepError extends Data.TaggedError("SweepError")<{
  readonly exitCode: number;
  readonly message: string;
}> {}

const failure = (message: string, exitCode = 1) =>
  new SweepError({ exitCode, message });

const Brief = Schema.Struct({
  issue: Schema.Struct({
    body: Schema.optionalKey(Schema.Unknown),
    number: Schema.Union([Schema.Int, Schema.String]),
    title: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
  repository: Schema.String,
  run_id: Schema.String,
});
const BriefJson = Schema.fromJsonString(Brief);
const Json = Schema.fromJsonString(Schema.Unknown);

const ReportJson = Schema.fromJsonString(
  // oxlint-disable-next-line sort-keys -- preserve the report artifact's field order.
  Schema.Struct({
    success: Schema.Literal(true),
    summary: Schema.String,
    tests: Schema.Literal("report-only"),
    base_sha: Schema.String,
    mode: Schema.Literal("security"),
  }),
  { space: 2 }
);

interface SweepPaths {
  readonly brief: string;
  readonly out: string;
  readonly prepare: string;
  readonly work: string;
}

const platformFailure =
  (message: string) => (_error: PlatformError.PlatformError) =>
    failure(message);

const stdout = (line: string) =>
  Effect.sync(() => {
    process.stdout.write(`${line}\n`);
  });

const stderr = (text: string) =>
  Effect.sync(() => {
    process.stderr.write(text);
  });

const isRegularFile = Effect.fnUntraced(function* isRegularFile(file: string) {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.stat(file).pipe(
    Effect.map((info) => info.type === "File"),
    Effect.catch((error) =>
      error.reason._tag === "NotFound"
        ? Effect.succeed(false)
        : Effect.fail(failure(`cannot inspect ${file}`))
    )
  );
});

const decodeEnvBrief = Effect.fnUntraced(function* decodeEnvBrief(
  encoded: string
) {
  const compact = encoded.replaceAll("\n", "");
  if (
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(
      compact
    )
  ) {
    return encoded;
  }
  const decoded = Buffer.from(compact, "base64").toString("utf-8");
  return (yield* Effect.isSuccess(Schema.decodeEffect(Json)(decoded)))
    ? decoded
    : encoded;
});

const loadBrief = Effect.fnUntraced(function* loadBrief(
  env: NodeJS.ProcessEnv,
  briefPath: string
) {
  const fs = yield* FileSystem.FileSystem;
  let synthesized = false;

  if (!(yield* isRegularFile(briefPath))) {
    const encoded = env.FACTORY_BRIEF_B64;
    const repository = env.FACTORY_REPO;
    let text: string;
    if (encoded) {
      text = yield* decodeEnvBrief(encoded);
    } else if (env.FACTORY_SECURITY_MODE === "nightly" && repository) {
      const millis = yield* Clock.currentTimeMillis;
      text = yield* Schema.encodeEffect(BriefJson)({
        issue: { body: "", number: 0, title: "nightly sweep" },
        repository,
        run_id: `nightly-${Math.trunc(millis / 1000)}`,
      }).pipe(
        Effect.mapError(() => failure("cannot encode the nightly brief"))
      );
      synthesized = true;
    } else {
      return yield* failure(`no ${briefPath}`, 78);
    }

    yield* fs
      .makeDirectory(path.dirname(briefPath), { recursive: true })
      .pipe(
        Effect.andThen(fs.writeFileString(briefPath, text)),
        Effect.mapError(platformFailure(`cannot write ${briefPath}`))
      );
    if (synthesized) {
      yield* stdout(`[security] synthesized nightly brief: repo=${repository}`);
    }
  }

  const text = yield* fs
    .readFileString(briefPath)
    .pipe(Effect.mapError(platformFailure(`cannot read ${briefPath}`)));
  const brief = yield* Schema.decodeEffect(BriefJson)(text).pipe(
    Effect.mapError(() => failure("the run brief is invalid"))
  );
  return { brief, text };
});

const ensureClone = Effect.fnUntraced(function* ensureClone(
  paths: SweepPaths,
  repoDir: string,
  repository: string
) {
  const fs = yield* FileSystem.FileSystem;
  const spawner = yield* ChildProcessSpawner;
  const present = yield* fs.stat(path.join(repoDir, ".git")).pipe(
    Effect.map((info) => info.type === "Directory"),
    Effect.catch((error) =>
      error.reason._tag === "NotFound"
        ? Effect.succeed(false)
        : Effect.fail(failure("cannot inspect the cloned repository"))
    )
  );
  if (present) {
    return;
  }

  const prepare = ChildProcess.make("sh", [paths.prepare], {
    env: { FACTORY_REPO: repository, WORK_DIR: paths.work },
    extendEnv: true,
    stderr: "inherit",
    stdin: "inherit",
    stdout: "inherit",
  });
  const exitCode = yield* spawner
    .exitCode(prepare)
    .pipe(Effect.mapError(platformFailure(`cannot run ${paths.prepare}`)));
  if (exitCode !== 0) {
    return yield* failure(
      `${paths.prepare} exited with code ${exitCode}`,
      exitCode
    );
  }
});

const gitHead = Effect.fnUntraced(function* gitHead(cwd: string) {
  const runner = yield* Process;
  const result = yield* runner
    .run({ args: ["rev-parse", "HEAD"], command: "git", cwd })
    .pipe(Effect.mapError(() => failure("cannot run git rev-parse HEAD")));
  if (result.exitCode !== 0) {
    yield* stderr(result.stderr);
    return yield* failure("git rev-parse HEAD failed", result.exitCode);
  }
  return result.stdout.trimEnd();
});

interface Scanner {
  readonly command: string;
  readonly args: readonly string[];
  readonly lines: number;
  readonly exitLabel?: string;
  readonly prelude?: string;
}

interface Section {
  readonly title: string;
  readonly scanners: readonly Scanner[];
  readonly optional?: true;
  readonly missing?: readonly string[];
}

const sections: readonly Section[] = [
  {
    scanners: [
      {
        args: ["detect", "--no-git", "--source", ".", "--verbose", "--redact"],
        command: "gitleaks",
        exitLabel: "gitleaks exit",
        lines: 300,
      },
    ],
    title: "gitleaks (secrets)",
  },
  {
    scanners: [
      {
        args: [
          "apps/factory/security/entrypoint.sh",
          "apps/factory/orchestrator/run.sh",
          "apps/factory/worker/entrypoint.sh",
        ],
        command: "shellcheck",
        exitLabel: "shellcheck exit",
        lines: 200,
      },
    ],
    title: "shellcheck (factory shell)",
  },
  {
    scanners: [
      {
        args: ["apps/factory/security/Dockerfile"],
        command: "hadolint",
        lines: 200,
      },
      {
        args: ["apps/factory/worker/Dockerfile"],
        command: "hadolint",
        lines: 100,
        prelude: "hadolint worker:",
      },
      {
        args: ["apps/factory/orchestrator/Dockerfile"],
        command: "hadolint",
        lines: 100,
        prelude: "hadolint orchestrator:",
      },
    ],
    title: "hadolint (Dockerfiles)",
  },
  {
    scanners: [
      {
        args: ["kustomize", "deploy/factory/base"],
        command: "kubectl",
        exitLabel: "kustomize exit",
        lines: 50,
      },
    ],
    title: "kustomize verify (deploy/factory)",
  },
  {
    missing: [
      "### semgrep (SAST, p/ci) — skipped (not installed)",
      "```",
      "semgrep not found",
      "```",
    ],
    optional: true,
    scanners: [
      {
        args: ["--config", "p/ci", "--error", "--timeout", "120"],
        command: "semgrep",
        exitLabel: "semgrep exit",
        lines: 400,
      },
    ],
    title: "semgrep (SAST, p/ci)",
  },
  {
    optional: true,
    scanners: [
      {
        args: [
          "fs",
          "--severity",
          "HIGH,CRITICAL",
          "--ignore-unfixed",
          "--format",
          "table",
          ".",
        ],
        command: "trivy",
        exitLabel: "trivy exit",
        lines: 300,
      },
    ],
    title: "trivy fs (HIGH,CRITICAL)",
  },
];

const hasTool = Effect.fnUntraced(function* hasTool(
  command: string,
  cwd: string
) {
  const spawner = yield* ChildProcessSpawner;
  const lookup = ChildProcess.make(
    "sh",
    ["-c", 'command -v "$1" >/dev/null 2>&1', "sh", command],
    { cwd }
  );
  return yield* spawner.exitCode(lookup).pipe(
    Effect.map((code) => code === 0),
    Effect.mapError(platformFailure(`cannot check for ${command}`))
  );
});

const runScanner = Effect.fnUntraced(function* runScanner(
  scanner: Scanner,
  cwd: string,
  reportPath: string
) {
  const fs = yield* FileSystem.FileSystem;
  const spawner = yield* ChildProcessSpawner;

  // Merge at the file-descriptor boundary before head, preserving both output
  // order and the legacy pipeline status (head, not the scanner).
  const pipeline = ChildProcess.make(
    "sh",
    [
      "-c",
      'limit=$1; shift; "$@" 2>&1 | head -n "$limit"',
      "sh",
      String(scanner.lines),
      scanner.command,
      ...scanner.args,
    ],
    { cwd, stderr: "inherit", stdin: "inherit" }
  );
  return yield* Effect.scoped(
    Effect.gen(function* appendScannerOutput() {
      const handle = yield* spawner.spawn(pipeline);
      yield* Stream.run(handle.stdout, fs.sink(reportPath, { flag: "a" }));
      return yield* handle.exitCode;
    })
  ).pipe(
    Effect.mapError(
      platformFailure(`cannot write scanner output for ${scanner.command}`)
    )
  );
});

const fence = "```";

const runSections = Effect.fnUntraced(function* runSections(
  cwd: string,
  reportPath: string
) {
  const fs = yield* FileSystem.FileSystem;
  const append = (...lines: readonly string[]) =>
    fs
      .writeFileString(reportPath, `${lines.join("\n")}\n`, { flag: "a" })
      .pipe(Effect.mapError(platformFailure(`cannot append to ${reportPath}`)));

  for (const section of sections) {
    const [first] = section.scanners;
    if (section.optional && first && !(yield* hasTool(first.command, cwd))) {
      if (section.missing) {
        yield* append(...section.missing);
      }
      continue;
    }
    yield* stdout(`[security] ${section.title}`);
    yield* append(`### ${section.title}`, fence);
    let exitCode = 0;
    for (const scanner of section.scanners) {
      if (scanner.prelude !== undefined) {
        yield* append(scanner.prelude);
      }
      exitCode = yield* runScanner(scanner, cwd, reportPath);
      if (scanner.exitLabel !== undefined) {
        yield* append(`${scanner.exitLabel} ${exitCode}`);
        exitCode = 0;
      }
    }
    if (exitCode !== 0) {
      yield* append(`(exit ${exitCode})`);
    }
    yield* append(fence, "");
  }
});

const gitPatch = Effect.fnUntraced(function* gitPatch(
  cwd: string,
  patchPath: string
) {
  const fs = yield* FileSystem.FileSystem;
  const spawner = yield* ChildProcessSpawner;
  const quiet = ChildProcess.make("git", ["diff", "--quiet"], {
    cwd,
    stderr: "inherit",
    stdout: "inherit",
  });
  const unchanged = yield* spawner.exitCode(quiet).pipe(
    Effect.map((code) => code === 0),
    Effect.orElseSucceed(() => false)
  );

  if (!unchanged) {
    const diff = ChildProcess.make("git", ["diff", "--binary"], {
      cwd,
      stderr: "ignore",
    });
    yield* Effect.scoped(
      Effect.gen(function* collectGitPatch() {
        yield* fs.writeFile(patchPath, new Uint8Array());
        const handle = yield* spawner.spawn(diff);
        yield* Stream.run(handle.stdout, fs.sink(patchPath, { flag: "a" }));
        yield* handle.exitCode;
      })
    ).pipe(Effect.ignore);
  }

  if (!(yield* isRegularFile(patchPath))) {
    yield* fs
      .writeFile(patchPath, new Uint8Array())
      .pipe(Effect.mapError(platformFailure(`cannot create ${patchPath}`)));
  }
});

const emitArtifact = Effect.fnUntraced(function* emitArtifact(
  name: string,
  contents: Uint8Array
) {
  yield* stdout(`---${name}_B64_BEGIN---`);
  yield* stdout(Buffer.from(contents).toString("base64"));
  yield* stdout(`---${name}_B64_END---`);
});

const defaultPaths = (): SweepPaths => ({
  brief: "/task/brief.json",
  out: "/out",
  prepare: "/usr/local/bin/prepare",
  work: process.env.WORK_DIR || "/work",
});

const escapeUnit = (unit: number) => `\\u${unit.toString(16).padStart(4, "0")}`;

const sweep = Effect.fnUntraced(function* sweep(paths: SweepPaths) {
  const fs = yield* FileSystem.FileSystem;
  const { brief, text } = yield* loadBrief(process.env, paths.brief);
  const issue = String(brief.issue.number);
  const mode =
    issue === "0" || issue === ""
      ? "nightly"
      : process.env.FACTORY_SECURITY_MODE || "per-issue";
  const title = brief.issue.title === null ? "None" : (brief.issue.title ?? "");
  const run = brief.run_id;
  const repo = brief.repository;

  yield* stdout(
    `[security] run=${run} repo=${repo} issue=#${issue} mode=${mode}`
  );
  const cwd = path.resolve(paths.work, "repo");
  yield* ensureClone(paths, cwd, repo);
  yield* Effect.sync(() => {
    delete process.env.GH_TOKEN;
    delete process.env.GITHUB_TOKEN;
  });

  const sha = yield* gitHead(cwd);
  const reportPath = path.join(paths.out, "report.md");
  const patchPath = path.join(paths.out, "patch.diff");
  const jsonPath = path.join(paths.out, "report.json");
  yield* fs
    .makeDirectory(paths.out, { recursive: true })
    .pipe(Effect.mapError(platformFailure(`cannot create ${paths.out}`)));
  const timestamp = DateTime.formatIso(yield* DateTime.now).replace(
    /\.\d+Z$/u,
    "Z"
  );
  const header = [
    `# Factory Security Report — ${repo} #${issue}: ${title}`,
    "",
    `- Run: \`${run}\` · base \`${sha}\` · mode \`${mode}\``,
    `- Profile: \`security\` · ${timestamp}`,
    ...(mode === "nightly" ? [] : [`- Issue: #${issue} — ${title}`]),
    "",
    ...(text.includes("opencode")
      ? ["_Harness tag (for triage): `opencode` — not enforced._", ""]
      : []),
    "## Scope",
    `- Repo: \`${repo}\` @ \`${sha}\``,
    "- Scanners: gitleaks, shellcheck, hadolint, semgrep, trivy, kustomize verify",
    "",
    "",
  ].join("\n");
  yield* fs
    .writeFileString(reportPath, header)
    .pipe(Effect.mapError(platformFailure(`cannot write ${reportPath}`)));
  yield* runSections(cwd, reportPath);
  yield* gitPatch(cwd, patchPath);

  yield* fs
    .writeFileString(jsonPath, "")
    .pipe(Effect.mapError(platformFailure(`cannot write ${jsonPath}`)));
  const read = (file: string) =>
    fs
      .readFile(file)
      .pipe(Effect.mapError(platformFailure(`cannot read ${file}`)));
  const markdown = yield* read(reportPath);
  const report = yield* Effect.try({
    catch: () => failure("the scanner report is not valid UTF-8"),
    try: () =>
      new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
        markdown
      ),
  });
  const summary = [...report.replaceAll(/\r\n?/gu, "\n")]
    .slice(0, 500)
    .join("")
    .replaceAll("\n", " ");
  const json = yield* Schema.encodeEffect(ReportJson)({
    base_sha: sha,
    mode: "security",
    success: true,
    summary,
    tests: "report-only",
  }).pipe(Effect.mapError(() => failure("cannot encode the scanner report")));
  const asciiJson = json.replaceAll(/[^\u0020-\u007E\n]/gu, (character) => {
    const code = character.codePointAt(0) ?? 0;
    if (code <= 0xff_ff) {
      return escapeUnit(code);
    }
    const pair = code - 0x1_00_00;
    return `${escapeUnit(0xd8_00 + Math.trunc(pair / 1024))}${escapeUnit(0xdc_00 + (pair % 1024))}`;
  });
  const jsonBytes = Buffer.from(`${asciiJson}\n`);
  yield* fs
    .writeFile(jsonPath, jsonBytes)
    .pipe(Effect.mapError(platformFailure(`cannot write ${jsonPath}`)));

  yield* stdout(asciiJson);
  const patch = yield* read(patchPath).pipe(
    Effect.orElseSucceed(() => new Uint8Array())
  );
  yield* emitArtifact("PATCH", patch);
  yield* emitArtifact("REPORT", jsonBytes);
  yield* emitArtifact("REPORT_MD", markdown);
});

const AppLayer = Layer.mergeAll(
  NodeServices.layer,
  ProcessLive.pipe(Layer.provide(NodeServices.layer))
);

export const securityEntrypoint = (paths = defaultPaths()) =>
  sweep(paths).pipe(
    Effect.matchEffect({
      onFailure: (error) =>
        stderr(`[security] FATAL: ${error.message}\n`).pipe(
          Effect.as(error.exitCode)
        ),
      onSuccess: () => Effect.succeed(0),
    }),
    Effect.tap((code) =>
      Effect.sync(() => {
        process.exitCode = code;
      })
    ),
    Effect.provide(AppLayer)
  );

if (
  process.argv[1] &&
  pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url
) {
  NodeRuntime.runMain(securityEntrypoint());
}
