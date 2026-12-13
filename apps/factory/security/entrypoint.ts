#!/usr/bin/env node
// Factory security worker: deterministic scanners only, no model. It keeps the
// old /task -> /out contract (brief in, patch and report out) so the
// orchestrator's publish path is shared with the code-pr worker.
//
// git and kubectl go through the process service; the scanners are not in that
// service's admitted command set, so they run through the same child-process
// spawner directly. This module owns the sweep's report shapes, its line caps
// and the credential scrub, which are policy rather than readings from a
// boundary.
import { Buffer } from "node:buffer";
import path from "node:path";

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { ProcessLive } from "@homelab/process/live";
import { Process, expectSuccess } from "@homelab/process/process";
import {
  Cause,
  Clock,
  Data,
  DateTime,
  Effect,
  Exit,
  FileSystem,
  Layer,
  Option,
  PlatformError,
  Schema,
  Stream,
} from "effect";
import { ChildProcess } from "effect/process";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

// ---------- the sweep's own contracts ----------

export const SweepErrorKinds = Schema.Literals([
  "config",
  "decode",
  "missing-brief",
  "process",
  "output",
  "answer",
]);
export type SweepErrorKind = typeof SweepErrorKinds.Type;

// Messages name a file, command or scanner, never brief contents or captured
// output: the brief carries the issue text and scanner output can carry a
// secret it found.
export class SweepError extends Data.TaggedError("SweepError")<{
  readonly kind: SweepErrorKind;
  readonly message: string;
}> {}

const sweepError = (kind: SweepErrorKind, message: string): SweepError =>
  new SweepError({ kind, message });

const fromProcessError = (error: { readonly message: string }): SweepError =>
  sweepError("process", error.message);

// The two kinds of run the CronJob and authenticated run dispatch.
export const SweepModes = Schema.Literals(["per-issue", "nightly"]);
export type SweepMode = typeof SweepModes.Type;

// owner/name, the shape the run marker and the panel allowlist use.
const Repository = Schema.String.check(
  Schema.isPattern(/^[^/\s]+\/[^/\s]+$/u)
).annotate({ description: "owner/name" });

// A nightly sweep synthesizes issue number 0; a per-issue run always has a
// positive number. Both are whole non-negative numbers, never a clamped read.
const Issue = Schema.Struct({
  body: Schema.optionalKey(Schema.String),
  number: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  title: Schema.optionalKey(Schema.String),
});

// The run brief the sweep reads. It is a narrower contract than the code-pr
// brief: the sweep only needs the run id, the repository, and the issue.
export const BriefSchema = Schema.Struct({
  issue: Issue,
  repository: Repository,
  run_id: Schema.NonEmptyString,
}).annotate({
  description: "Typed run input mounted at /task/brief.json.",
  title: "Factory security run input (ADR-001 D5)",
});
export type Brief = typeof BriefSchema.Type;

const BriefFromJson = Schema.fromJsonString(BriefSchema);

// Git commit ids are 40 hex characters for SHA-1 and 64 for SHA-256; anything
// else is not a commit id and cannot become a report's base.
const CommitId = Schema.String.check(Schema.isPattern(/^[0-9a-f]{40,64}$/u));

export const SweepEnvSchema = Schema.Struct({
  FACTORY_BRIEF_B64: Schema.optionalKey(Schema.String),
  FACTORY_REPO: Schema.optionalKey(Repository),
  FACTORY_SECURITY_MODE: Schema.optionalKey(Schema.String),
  WORK_DIR: Schema.optionalKey(Schema.String),
});
export type SweepEnv = typeof SweepEnvSchema.Type;

// A blank security mode is the CronJob's "unset", which the old shell took as
// per-issue. A present, unknown value is an issue rather than a silent default.
export const requestedMode = (
  env: SweepEnv
): Effect.Effect<SweepMode, SweepError> => {
  const raw = env.FACTORY_SECURITY_MODE?.trim() ?? "";
  if (raw.length === 0) {
    return Effect.succeed("per-issue");
  }
  return Schema.decodeUnknownEffect(SweepModes)(raw).pipe(
    Effect.mapError(() =>
      sweepError("config", "FACTORY_SECURITY_MODE is not a known sweep mode")
    )
  );
};

export interface SweepPaths {
  readonly brief: string;
  readonly out: string;
  readonly prepare: string;
  readonly work: string;
}

// The Job mounts /task, /out and /work; only the work dir is configurable,
// because a Job spec without the initContainer may choose another clone root.
export const defaultPaths = (env: SweepEnv): SweepPaths => {
  const work = env.WORK_DIR?.trim();
  return {
    brief: "/task/brief.json",
    out: "/out",
    prepare: "/usr/local/bin/prepare",
    work: work === undefined || work.length === 0 ? "/work" : work,
  };
};

// ---------- boundaries ----------

const io = <A>(
  effect: Effect.Effect<A, PlatformError.PlatformError>,
  message: string
): Effect.Effect<A, SweepError> =>
  effect.pipe(Effect.mapError(() => sweepError("config", message)));

const fileExists = (
  fs: FileSystem.FileSystem,
  filePath: string
): Effect.Effect<boolean, SweepError> =>
  io(fs.exists(filePath), `cannot inspect ${filePath}`);

const readOptional = (
  fs: FileSystem.FileSystem,
  filePath: string
): Effect.Effect<Option.Option<string>, SweepError> =>
  Effect.gen(function* readOptionalFile() {
    const present = yield* fileExists(fs, filePath);
    if (!present) {
      return Option.none();
    }
    const text = yield* io(
      fs.readFileString(filePath),
      `cannot read ${filePath}`
    );
    return Option.some(text);
  });

const decodeBrief = (text: string): Effect.Effect<Brief, SweepError> =>
  Schema.decodeEffect(BriefFromJson)(text).pipe(
    Effect.mapError(() => sweepError("decode", "the run brief is invalid"))
  );

const writeBrief = (
  fs: FileSystem.FileSystem,
  filePath: string,
  text: string
): Effect.Effect<void, SweepError> =>
  io(
    fs
      .makeDirectory(path.dirname(filePath), { recursive: true })
      .pipe(Effect.andThen(fs.writeFileString(filePath, text))),
    `cannot write ${filePath}`
  );

// A brief arrives mounted, or base64 in the Job env. The env copy is used only
// when it parses as the brief; otherwise the raw value is written so the
// failure is visible in the file the next reader opens.
const fromBase64 = (
  fs: FileSystem.FileSystem,
  paths: SweepPaths,
  encoded: string
): Effect.Effect<string, SweepError> =>
  Effect.gen(function* materializeBrief() {
    const decoded = Buffer.from(encoded, "base64").toString("utf-8");
    const valid = yield* Effect.isSuccess(decodeBrief(decoded));
    const text = valid ? decoded : encoded;
    yield* writeBrief(fs, paths.brief, text);
    return text;
  });

// The nightly CronJob passes FACTORY_REPO but no brief. The run id is derived
// from the clock service rather than the host, so a test can control it.
const synthesizeNightly = (
  fs: FileSystem.FileSystem,
  paths: SweepPaths,
  repository: string
): Effect.Effect<string, SweepError> =>
  Effect.gen(function* synthesizeNightlyBrief() {
    const millis = yield* Clock.currentTimeMillis;
    const brief: Brief = {
      issue: { number: 0, title: "nightly sweep" },
      repository,
      run_id: `nightly-${Math.trunc(millis / 1000)}`,
    };
    const text = yield* Schema.encodeEffect(BriefFromJson)(brief).pipe(
      Effect.mapError(() =>
        sweepError("decode", "the nightly brief could not be encoded")
      )
    );
    yield* writeBrief(fs, paths.brief, text);
    return text;
  });

interface LoadedBrief {
  readonly brief: Brief;
  readonly text: string;
}

const loadBrief = (
  fs: FileSystem.FileSystem,
  env: SweepEnv,
  paths: SweepPaths,
  requested: SweepMode
): Effect.Effect<LoadedBrief, SweepError> =>
  Effect.gen(function* loadRunBrief() {
    const mounted = yield* readOptional(fs, paths.brief);
    let text = Option.getOrUndefined(mounted);
    if (
      text === undefined &&
      env.FACTORY_BRIEF_B64 !== undefined &&
      env.FACTORY_BRIEF_B64.length > 0
    ) {
      text = yield* fromBase64(fs, paths, env.FACTORY_BRIEF_B64);
    }
    if (
      text === undefined &&
      requested === "nightly" &&
      env.FACTORY_REPO !== undefined
    ) {
      text = yield* synthesizeNightly(fs, paths, env.FACTORY_REPO);
    }
    if (text === undefined) {
      return yield* sweepError("missing-brief", `no ${paths.brief}`);
    }
    const brief = yield* decodeBrief(text);
    return { brief, text };
  });

// ---------- external tools ----------

interface ToolSpec {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd?: string;
  readonly env?: Record<string, string | undefined>;
  // The clone step is the one child allowed to see the GitHub credentials.
  readonly keepCredentials?: boolean;
}

interface ToolResult {
  readonly exitCode: number;
  readonly output: string;
}

// Scanner output is captured whole then capped by lines, like the old
// `| head -n`. The byte cap is a safety bound: a runaway scanner fails the
// invocation rather than filling memory or being silently shortened.
const CAPTURE_LIMIT_BYTES = 8 * 1024 * 1024;

interface Captured {
  readonly bytes: number;
  readonly chunks: readonly Uint8Array[];
}

const captureCombined = (
  stream: Stream.Stream<Uint8Array, PlatformError.PlatformError>
): Effect.Effect<string, SweepError> =>
  Stream.runFoldEffect(
    stream,
    (): Captured => ({ bytes: 0, chunks: [] }),
    (state, chunk) => {
      const bytes = state.bytes + chunk.length;
      return bytes > CAPTURE_LIMIT_BYTES
        ? Effect.fail(
            sweepError(
              "output",
              "the scanner output exceeded the capture limit"
            )
          )
        : Effect.succeed({ bytes, chunks: [...state.chunks, chunk] });
    }
  ).pipe(
    Effect.mapError((cause) =>
      PlatformError.isPlatformError(cause)
        ? sweepError("process", "cannot read the scanner output")
        : cause
    ),
    Effect.map((captured) =>
      Buffer.concat(captured.chunks, captured.bytes).toString("utf-8")
    )
  );

const isNotFound = (error: unknown): boolean =>
  PlatformError.isPlatformError(error) && error.reason._tag === "NotFound";

// A missing binary is an ordinary answer here: the old shell let the scanner
// line report "not found" and kept going, so the sweep treats it as an
// optional tool rather than a transport failure.
const runTool = (
  spawner: ChildProcessSpawner["Service"],
  spec: ToolSpec
): Effect.Effect<Option.Option<ToolResult>, SweepError> =>
  Effect.gen(function* runExternalTool() {
    const attempt = yield* Effect.exit(
      Effect.scoped(
        Effect.gen(function* spawnScanner() {
          const scrub =
            spec.keepCredentials === true
              ? {}
              : { GH_TOKEN: undefined, GITHUB_TOKEN: undefined };
          const command = ChildProcess.make(spec.command, spec.args, {
            cwd: spec.cwd,
            env: { ...scrub, ...spec.env },
            extendEnv: true,
            stdin: "ignore",
          });
          const handle = yield* spawner.spawn(command);
          const outcome = yield* Effect.all(
            {
              exitCode: handle.exitCode,
              output: captureCombined(handle.all),
            },
            { concurrency: "unbounded" }
          );
          return outcome;
        })
      )
    );
    if (Exit.isSuccess(attempt)) {
      return Option.some(attempt.value);
    }
    const failure = Cause.findErrorOption(attempt.cause);
    if (Option.isSome(failure) && isNotFound(failure.value)) {
      return Option.none();
    }
    return yield* sweepError("process", `cannot run ${spec.command}`);
  });

const requiredTool = (
  spawner: ChildProcessSpawner["Service"],
  command: string,
  spec: ToolSpec
): Effect.Effect<ToolResult, SweepError> =>
  runTool(spawner, spec).pipe(
    Effect.map(
      Option.getOrElse((): ToolResult => ({
        exitCode: 127,
        output: `${command}: command not found`,
      }))
    )
  );

// ---------- the report ----------

interface SweepSection {
  readonly body: string;
  readonly exitLine?: string;
  readonly title: string;
}

const firstLines = (text: string, limit: number): string =>
  text.split("\n").slice(0, limit).join("\n").replace(/\n+$/u, "");

const sectionOf = (
  title: string,
  result: ToolResult,
  limit: number,
  exitLabel?: string
): SweepSection => ({
  body: firstLines(result.output, limit),
  ...(exitLabel === undefined
    ? {}
    : { exitLine: `${exitLabel} ${result.exitCode}` }),
  title,
});

const renderReport = (
  meta: {
    readonly baseSha: string;
    readonly harness: string | undefined;
    readonly issueNumber: number;
    readonly issueTitle: string;
    readonly mode: SweepMode;
    readonly repository: string;
    readonly runId: string;
    readonly timestamp: string;
  },
  sections: readonly SweepSection[]
): string => {
  const lines: string[] = [
    `# Factory Security Report — ${meta.repository} #${meta.issueNumber}: ${meta.issueTitle}`,
    "",
    `- Run: \`${meta.runId}\` · base \`${meta.baseSha}\` · mode \`${meta.mode}\``,
    `- Profile: \`security\` · ${meta.timestamp}`,
  ];
  if (meta.mode !== "nightly") {
    lines.push(`- Issue: #${meta.issueNumber} — ${meta.issueTitle}`);
  }
  lines.push("");
  if (meta.harness !== undefined) {
    lines.push(
      `_Harness tag (for triage): \`${meta.harness}\` — not enforced._`,
      ""
    );
  }
  lines.push(
    "## Scope",
    `- Repo: \`${meta.repository}\` @ \`${meta.baseSha}\``,
    "- Scanners: gitleaks, shellcheck, hadolint, semgrep, trivy, kustomize verify",
    ""
  );
  for (const section of sections) {
    lines.push(`### ${section.title}`, "```");
    if (section.body.length > 0) {
      lines.push(section.body);
    }
    if (section.exitLine !== undefined) {
      lines.push(section.exitLine);
    }
    lines.push("```", "");
  }
  return lines.join("\n");
};

// The publish path reads these fields; the shape is pinned so a later change
// to the report cannot silently break the orchestrator's decode.
export const ReportJson = Schema.Struct({
  base_sha: CommitId,
  mode: Schema.Literals(["security"]),
  success: Schema.Boolean,
  summary: Schema.String,
  tests: Schema.Literals(["report-only"]),
});

const renderReportJson = (
  reportMarkdown: string,
  baseSha: string
): Effect.Effect<string, SweepError> => {
  const summary = reportMarkdown.slice(0, 500).replaceAll("\n", " ");
  return Schema.encodeEffect(Schema.fromJsonString(ReportJson, { space: 2 }))({
    base_sha: baseSha,
    mode: "security",
    success: true,
    summary,
    tests: "report-only",
  }).pipe(
    Effect.mapError(() =>
      sweepError("decode", "the report could not be encoded")
    ),
    Effect.map((text) => `${text}\n`)
  );
};

// ---------- the sweep ----------

const gitHead = (
  runner: Process["Service"],
  cwd: string
): Effect.Effect<string, SweepError> =>
  Effect.gen(function* readHead() {
    const result = yield* runner
      .run({ args: ["rev-parse", "HEAD"], command: "git", cwd })
      .pipe(Effect.mapError(fromProcessError));
    const ok = yield* expectSuccess(result).pipe(
      Effect.mapError(fromProcessError)
    );
    const sha = ok.stdout.trim();
    return yield* Schema.decodeEffect(CommitId)(sha).pipe(
      Effect.mapError(() =>
        sweepError("answer", "git rev-parse HEAD did not return a commit id")
      )
    );
  });

const DIFF_LIMIT_BYTES = 64 * 1024 * 1024;

// Scanners do not modify the tree, so the patch is normally empty. A non-zero
// `git diff --quiet` is git's "there is a difference" answer, not a failure.
const gitPatch = (
  runner: Process["Service"],
  cwd: string
): Effect.Effect<string, SweepError> =>
  Effect.gen(function* readPatch() {
    const quiet = yield* runner.run({
      args: ["diff", "--quiet"],
      command: "git",
      cwd,
    });
    if (quiet.exitCode === 0) {
      return "";
    }
    const diff = yield* runner.run({
      args: ["diff", "--binary"],
      command: "git",
      cwd,
      maxOutputBytes: DIFF_LIMIT_BYTES,
    });
    return diff.stdout;
  }).pipe(Effect.mapError(fromProcessError));

const ensureClone = (
  fs: FileSystem.FileSystem,
  spawner: ChildProcessSpawner["Service"],
  env: SweepEnv,
  paths: SweepPaths,
  repoDir: string
): Effect.Effect<void, SweepError> =>
  Effect.gen(function* prepareClone() {
    const present = yield* fileExists(fs, path.join(repoDir, ".git"));
    if (present) {
      return;
    }
    const result = yield* requiredTool(spawner, paths.prepare, {
      args: [],
      command: paths.prepare,
      ...(env.FACTORY_REPO === undefined
        ? {}
        : { env: { FACTORY_REPO: env.FACTORY_REPO } }),
      keepCredentials: true,
    });
    if (result.exitCode !== 0) {
      return yield* sweepError(
        "process",
        `${paths.prepare} exited with code ${result.exitCode}`
      );
    }
  });

// The old entrypoint unsets the GitHub credentials before it runs git and the
// scanners, so a token can reach the clone step and nothing after it.
const clearCredentials = (): Effect.Effect<void> =>
  Effect.sync(() => {
    delete process.env.GH_TOKEN;
    delete process.env.GITHUB_TOKEN;
  });

const runSections = (
  runner: Process["Service"],
  spawner: ChildProcessSpawner["Service"],
  cwd: string
): Effect.Effect<readonly SweepSection[], SweepError> =>
  Effect.gen(function* runScannerSections() {
    const sections: SweepSection[] = [];

    const secrets = yield* requiredTool(spawner, "gitleaks", {
      args: ["detect", "--no-git", "--source", ".", "--verbose"],
      command: "gitleaks",
      cwd,
    });
    sections.push(
      sectionOf("gitleaks (secrets)", secrets, 300, "gitleaks exit")
    );

    const shell = yield* requiredTool(spawner, "shellcheck", {
      args: [
        "apps/factory/security/entrypoint.sh",
        "apps/factory/orchestrator/run.sh",
        "apps/factory/worker/entrypoint.sh",
      ],
      command: "shellcheck",
      cwd,
    });
    sections.push(
      sectionOf("shellcheck (factory shell)", shell, 200, "shellcheck exit")
    );

    const securityImage = yield* requiredTool(spawner, "hadolint", {
      args: ["apps/factory/security/Dockerfile"],
      command: "hadolint",
      cwd,
    });
    const workerImage = yield* requiredTool(spawner, "hadolint", {
      args: ["apps/factory/worker/Dockerfile"],
      command: "hadolint",
      cwd,
    });
    const orchestratorImage = yield* requiredTool(spawner, "hadolint", {
      args: ["apps/factory/orchestrator/Dockerfile"],
      command: "hadolint",
      cwd,
    });
    sections.push({
      body: [
        firstLines(securityImage.output, 200),
        "hadolint worker:",
        firstLines(workerImage.output, 100),
        "hadolint orchestrator:",
        firstLines(orchestratorImage.output, 100),
      ].join("\n"),
      title: "hadolint (Dockerfiles)",
    });

    const kustomize = yield* runner
      .run({
        args: ["kustomize", "deploy/factory/base"],
        command: "kubectl",
        cwd,
      })
      .pipe(Effect.mapError(fromProcessError));
    sections.push(
      sectionOf(
        "kustomize verify (deploy/factory)",
        {
          exitCode: kustomize.exitCode,
          output: `${kustomize.stdout}${kustomize.stderr}`,
        },
        50,
        "kustomize exit"
      )
    );

    const semgrep = yield* runTool(spawner, {
      args: ["--config", "p/ci", "--error", "--timeout", "120"],
      command: "semgrep",
      cwd,
    });
    if (Option.isSome(semgrep)) {
      sections.push(
        sectionOf("semgrep (SAST, p/ci)", semgrep.value, 400, "semgrep exit")
      );
    } else {
      sections.push({
        body: "semgrep not found",
        title: "semgrep (SAST, p/ci) — skipped (not installed)",
      });
    }

    const trivy = yield* runTool(spawner, {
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
      cwd,
    });
    if (Option.isSome(trivy)) {
      sections.push(
        sectionOf("trivy fs (HIGH,CRITICAL)", trivy.value, 300, "trivy exit")
      );
    }

    return sections;
  });

const base64 = (text: string): string =>
  Buffer.from(text, "utf-8").toString("base64");

export interface SweepOutcome {
  readonly exitCode: number;
  readonly stderr: readonly string[];
  readonly stdout: readonly string[];
}

const writeOutputs = (
  fs: FileSystem.FileSystem,
  out: string,
  values: {
    readonly patch: string;
    readonly report: string;
    readonly reportMarkdown: string;
  }
): Effect.Effect<void, SweepError> =>
  io(
    fs
      .makeDirectory(out, { recursive: true })
      .pipe(
        Effect.andThen(
          fs.writeFileString(path.join(out, "report.md"), values.reportMarkdown)
        ),
        Effect.andThen(
          fs.writeFileString(path.join(out, "patch.diff"), values.patch)
        ),
        Effect.andThen(
          fs.writeFileString(path.join(out, "report.json"), values.report)
        )
      ),
    `cannot write the sweep output to ${out}`
  );

export const runSweep = (
  env: SweepEnv,
  paths: SweepPaths
): Effect.Effect<
  SweepOutcome,
  SweepError,
  FileSystem.FileSystem | Process | ChildProcessSpawner
> =>
  Effect.gen(function* runSecuritySweep() {
    const fs = yield* FileSystem.FileSystem;
    const runner = yield* Process;
    const spawner = yield* ChildProcessSpawner;

    const requested = yield* requestedMode(env);
    const loaded = yield* loadBrief(fs, env, paths, requested);
    const { brief } = loaded;
    const repoDir = path.join(paths.work, "repo");
    yield* ensureClone(fs, spawner, env, paths, repoDir);
    yield* clearCredentials();
    const baseSha = yield* gitHead(runner, repoDir);
    // The report shows whole seconds, matching the old date format.
    const timestamp = DateTime.formatIso(yield* DateTime.now).replace(
      /\.\d+Z$/u,
      "Z"
    );
    const mode = brief.issue.number === 0 ? "nightly" : requested;
    const issueTitle = brief.issue.title ?? "";
    const harness = loaded.text.includes("opencode") ? "opencode" : undefined;

    const sections = yield* runSections(runner, spawner, repoDir);
    const reportMarkdown = renderReport(
      {
        baseSha,
        harness,
        issueNumber: brief.issue.number,
        issueTitle,
        mode,
        repository: brief.repository,
        runId: brief.run_id,
        timestamp,
      },
      sections
    );
    const patch = yield* gitPatch(runner, repoDir);
    const report = yield* renderReportJson(reportMarkdown, baseSha);
    yield* writeOutputs(fs, paths.out, { patch, report, reportMarkdown });

    return {
      exitCode: 0,
      stderr: [],
      stdout: [
        `[security] run=${brief.run_id} repo=${brief.repository} issue=#${brief.issue.number} mode=${mode}`,
        ...sections.map((section) => `[security] ${section.title}`),
        report.trimEnd(),
        "---PATCH_B64_BEGIN---",
        base64(patch),
        "---PATCH_B64_END---",
        "---REPORT_B64_BEGIN---",
        base64(report),
        "---REPORT_B64_END---",
        "---REPORT_MD_B64_BEGIN---",
        base64(reportMarkdown),
        "---REPORT_MD_B64_END---",
      ],
    };
  });

const failureOutcome = (error: SweepError): SweepOutcome => ({
  exitCode: error.kind === "missing-brief" ? 78 : 1,
  stderr: [`[security] FATAL: ${error.message}`],
  stdout: [],
});

// One layer for the whole program: Node owns the filesystem and the child
// spawner, and the process service is built on top of the same spawner.
const AppLayer = Layer.mergeAll(
  NodeServices.layer,
  ProcessLive.pipe(Layer.provide(NodeServices.layer))
);

const program = Effect.gen(function* sweepFromEnvironment() {
  const env = yield* Schema.decodeEffect(SweepEnvSchema)(process.env).pipe(
    Effect.mapError(() =>
      sweepError("config", "the sweep environment is invalid")
    )
  );
  const outcome = yield* runSweep(env, defaultPaths(env)).pipe(
    Effect.match({
      onFailure: failureOutcome,
      onSuccess: (value) => value,
    })
  );
  yield* Effect.sync(() => {
    for (const line of outcome.stdout) {
      process.stdout.write(`${line}\n`);
    }
    for (const line of outcome.stderr) {
      process.stderr.write(`${line}\n`);
    }
    process.exitCode = outcome.exitCode;
  });
}).pipe(Effect.provide(AppLayer));

if (import.meta.main) {
  NodeRuntime.runMain(program);
}
