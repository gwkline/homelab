// Factory worker prepare step: the Job's initContainer and the only factory
// container that holds a GitHub credential. It clones FACTORY_REPO into
// ${WORK_DIR}/repo and syncs the pinned private skills, then exits, so the
// agent container starts with no token in its env, files or /proc.
//
// The token reaches git only through a throwaway GIT_ASKPASS helper, never a
// URL or an argument, so nothing git records (.git/config, FETCH_HEAD) or
// anything the process list shows contains it.
//
// Behaviour and exit codes are the shell prepare step's contract (ADR-001
// D5/D6): 0 prepared · 1 clone failed or stalled (retryable) · 78 cannot
// attempt: misconfiguration or a failed private-skills sync.
//
// oxlint-disable promise/prefer-await-to-callbacks -- slop: Effect.gen, map and
// catch handlers are Effect's own API; oxlint.config.ts already turns this off
// for Effect code under packages/ and apps/console/.
import path from "node:path";

import type { CommandResult, CommandSpec } from "@homelab/process/command";
import type { ProcessError } from "@homelab/process/errors";
import { Process } from "@homelab/process/process";
import {
  Config,
  ConfigProvider,
  Console,
  Data,
  Effect,
  FileSystem,
  Option,
  Result,
  Schema,
  SchemaGetter,
} from "effect";
import type { Scope } from "effect";

const DEFAULT_WORK_DIR = "/work";

// Git's own low-speed watchdog aborts a stalled transfer; the outer bound only
// has to be large enough that a slow-but-live clone is not cut off, because the
// process boundary's thirty-second default is far below a real clone.
const LOW_SPEED_LIMIT = 1000;
const LOW_SPEED_TIME_S = 30;
const CLONE_TIMEOUT_MS = 10 * 60_000;
const CLONE_DEPTH = "20";

// EX_CONFIG (78) is "cannot attempt"; 1 is "this run failed and a retry may
// work". The numbers are the Job contract, not a choice this file can change.
export const PREPARE_EXIT_CANNOT_ATTEMPT = 78;
export const PREPARE_EXIT_RETRYABLE = 1;

// The two failure outcomes the orchestrator tells apart when deciding whether
// to retry an issue or park it as stuck.
export const PrepareFailureKind = Schema.Literals([
  "cannot-attempt",
  "retryable",
]);

export class PrepareError extends Data.TaggedError("PrepareError")<{
  readonly kind: typeof PrepareFailureKind.Type;
  readonly exitCode: number;
  readonly message: string;
}> {}

const cannotAttempt = (message: string): PrepareError =>
  new PrepareError({
    exitCode: PREPARE_EXIT_CANNOT_ATTEMPT,
    kind: "cannot-attempt",
    message: `CANNOT ATTEMPT: ${message}`,
  });

const retryable = (message: string): PrepareError =>
  new PrepareError({
    exitCode: PREPARE_EXIT_RETRYABLE,
    kind: "retryable",
    message: `FATAL: ${message}`,
  });

// A skills sync failure carries the service's reason; prepare turns it into
// the cannot-attempt line that names the credential to check.
export const SkillsSyncFailureSchema = Schema.Struct({
  reason: Schema.NullOr(Schema.String),
});
export type SkillsSyncFailure = typeof SkillsSyncFailureSchema.Type;

export interface PrepareDependencies {
  // A false result indicates an image built without the skills library.
  readonly syncSkills?: (
    ref: string
  ) => Effect.Effect<boolean, SkillsSyncFailure>;
}

export interface PrepareResult {
  readonly checkoutRef: string | null;
  readonly cloned: boolean;
  readonly head: string | null;
  readonly repository: string;
  readonly skillsSynced: boolean;
}

// An empty value is an absent one, matching the shell's `-n` tests: Kubernetes
// renders an unset variable as absent and an explicitly empty one as "".
const absentIfEmpty = Schema.String.pipe(
  Schema.decodeTo(Schema.NullOr(Schema.NonEmptyString), {
    decode: SchemaGetter.transform((raw: string) =>
      raw.length === 0 ? null : raw
    ),
    encode: SchemaGetter.transform((value: string | null) => value ?? ""),
  })
);

// owner/name, the shape both the worker contract and the run marker use.
const Repository = Schema.String.check(
  Schema.isPattern(/^[^/\s]+\/[^/\s]+$/u)
).annotate({ description: "owner/name" });

const PrepareConfigSchema = Schema.Struct({
  cloneRef: absentIfEmpty,
  cloneUrl: absentIfEmpty,
  ghToken: absentIfEmpty,
  githubToken: absentIfEmpty,
  repository: absentIfEmpty,
  skillsRef: absentIfEmpty,
  tokenFile: absentIfEmpty,
  workDir: absentIfEmpty,
});
type PrepareConfig = typeof PrepareConfigSchema.Type;

const rawPrepareConfig = Config.all({
  cloneRef: Config.String("FACTORY_CLONE_REF").pipe(Config.withDefault("")),
  cloneUrl: Config.String("CLONE_URL").pipe(Config.withDefault("")),
  ghToken: Config.String("GH_TOKEN").pipe(Config.withDefault("")),
  githubToken: Config.String("GITHUB_TOKEN").pipe(Config.withDefault("")),
  repository: Config.String("FACTORY_REPO").pipe(Config.withDefault("")),
  skillsRef: Config.String("SKILLS_REF").pipe(Config.withDefault("")),
  tokenFile: Config.String("GITHUB_TOKEN_FILE").pipe(Config.withDefault("")),
  workDir: Config.String("WORK_DIR").pipe(Config.withDefault("")),
});

const decodePrepareConfig = Schema.decodeUnknownEffect(PrepareConfigSchema);

const readConfig = (
  env: Readonly<Record<string, string | undefined>>
): Effect.Effect<PrepareConfig, PrepareError> =>
  rawPrepareConfig.pipe(
    Effect.mapError(() =>
      cannotAttempt("the prepare environment could not be read")
    ),
    Effect.flatMap(decodePrepareConfig),
    Effect.mapError(() =>
      cannotAttempt("the prepare environment is not valid")
    ),
    Effect.provideService(
      ConfigProvider.ConfigProvider,
      ConfigProvider.fromEnvRecord(env, { preserveEmptyStrings: true })
    )
  );

const requireRepository = (
  repository: string | null
): Effect.Effect<string, PrepareError> => {
  if (repository === null) {
    return Effect.fail(
      cannotAttempt("FACTORY_REPO must be owner/name (got '')")
    );
  }
  return Result.match(Schema.decodeUnknownResult(Repository)(repository), {
    onFailure: () =>
      Effect.fail(
        cannotAttempt(`FACTORY_REPO must be owner/name (got '${repository}')`)
      ),
    onSuccess: Effect.succeed,
  });
};

// The helper is a script, not a value: the token stays in the environment the
// process boundary injects as a secret, so it is never written to disk and
// never appears in argv.
const ASKPASS_SCRIPT = `#!/bin/sh
case "$1" in
  Username*) echo x-access-token ;;
  Password*) printf %s "\${PREPARE_TOKEN}" ;;
esac
`;

interface GitAuth {
  readonly env: Record<string, string>;
  readonly secrets: Record<string, string> | undefined;
}

const withGitAuth = <A, E, R>(
  token: string | null,
  use: (auth: GitAuth) => Effect.Effect<A, E, R>
): Effect.Effect<
  A,
  E | PrepareError,
  R | FileSystem.FileSystem | Scope.Scope
> =>
  Effect.gen(function* prepareAskpass() {
    const fs = yield* FileSystem.FileSystem;
    const askpass = yield* fs
      .makeTempFileScoped({ prefix: "factory-prepare-askpass-" })
      .pipe(
        Effect.mapError(() =>
          retryable("could not create the git credential helper")
        )
      );
    yield* fs
      .writeFileString(askpass, ASKPASS_SCRIPT)
      .pipe(
        Effect.mapError(() =>
          retryable("could not write the git credential helper")
        )
      );
    yield* fs
      .chmod(askpass, 0o700)
      .pipe(
        Effect.mapError(() =>
          retryable("could not make the git credential helper executable")
        )
      );
    return yield* use({
      env: {
        GIT_ASKPASS: askpass,
        GIT_TERMINAL_PROMPT: "0",
        PREPARE_TOKEN: "",
      },
      secrets: token === null ? undefined : { PREPARE_TOKEN: token },
    });
  });

// File tokens arrive with a trailing newline; the shell stripped every space
// before using one, and an all-space file leaves the clone anonymous.
const onlyWhenPresent = (value: string | null): string | null =>
  value === null || value.length === 0 ? null : value;

const readToken = (
  fs: FileSystem.FileSystem,
  config: PrepareConfig
): Effect.Effect<string | null> => {
  // The shell preferred a readable token file even when it held nothing, and
  // fell through to the environment only when the file could not be read.
  if (config.tokenFile === null) {
    return Effect.succeed(
      onlyWhenPresent(config.ghToken ?? config.githubToken)
    );
  }
  return fs.readFileString(config.tokenFile).pipe(
    Effect.map((contents) => contents.replaceAll(/\s/gu, "")),
    Effect.option,
    Effect.map((fromFile) => {
      const selected = Option.isSome(fromFile)
        ? fromFile.value
        : onlyWhenPresent(config.ghToken ?? config.githubToken);
      return onlyWhenPresent(selected);
    })
  );
};

const runGit = (
  process: Process["Service"],
  spec: CommandSpec,
  label: string
): Effect.Effect<CommandResult, PrepareError> =>
  process
    .run(spec)
    .pipe(
      Effect.mapError((error: ProcessError) =>
        retryable(`${label} failed: ${error.message}`)
      )
    );

const shortHead = (
  process: Process["Service"],
  repoPath: string
): Effect.Effect<string | null> =>
  runGit(
    process,
    { args: ["rev-parse", "--short", "HEAD"], command: "git", cwd: repoPath },
    "rev-parse"
  ).pipe(
    Effect.map((result) =>
      result.exitCode === 0 ? result.stdout.trim() : null
    ),
    Effect.catchTag("PrepareError", () => Effect.succeed(null))
  );

interface CloneContext {
  readonly cloneUrl: string;
  readonly fs: FileSystem.FileSystem;
  readonly process: Process["Service"];
  readonly repoPath: string;
  readonly repository: string;
  readonly token: string | null;
  readonly workDir: string;
}

const directoryExists = (
  fs: FileSystem.FileSystem,
  dir: string
): Effect.Effect<boolean, PrepareError> =>
  fs.lstat(dir).pipe(
    Effect.map((info) => info.type),
    Effect.catchEager((error) =>
      error.reason._tag === "NotFound"
        ? Effect.succeed(null)
        : Effect.fail(retryable(`could not inspect ${dir}`))
    ),
    Effect.flatMap((type) =>
      type === null || type === "Directory"
        ? Effect.succeed(type === "Directory")
        : Effect.fail(cannotAttempt(`${dir} must be a real directory`))
    )
  );

const cloneIfNeeded = (
  context: CloneContext
): Effect.Effect<boolean, PrepareError, FileSystem.FileSystem | Scope.Scope> =>
  Effect.gen(function* cloneRepo() {
    const { fs, process, repoPath, repository, token, workDir } = context;
    yield* directoryExists(fs, workDir);
    const repoExists = yield* directoryExists(fs, repoPath);
    if (
      repoExists &&
      (yield* directoryExists(fs, path.join(repoPath, ".git")))
    ) {
      yield* Console.log(`[prepare] ${repoPath} already cloned`);
      return false;
    }
    yield* fs
      .makeDirectory(workDir, { recursive: true })
      .pipe(
        Effect.mapError(() =>
          retryable(`could not create the work directory ${workDir}`)
        )
      );
    yield* withGitAuth(token, (auth) =>
      Effect.gen(function* cloneWithAuth() {
        const result = yield* runGit(
          process,
          {
            args: [
              "-c",
              `http.lowSpeedLimit=${LOW_SPEED_LIMIT}`,
              "-c",
              `http.lowSpeedTime=${LOW_SPEED_TIME_S}`,
              "clone",
              "-q",
              "--depth",
              CLONE_DEPTH,
              "--",
              context.cloneUrl,
              repoPath,
            ],
            command: "git",
            env: auth.env,
            secrets: auth.secrets,
            timeoutMs: CLONE_TIMEOUT_MS,
          },
          `clone of ${repository}`
        );
        if (result.exitCode !== 0) {
          return yield* Effect.fail(
            retryable(`clone of ${repository} failed (or stalled >30s)`)
          );
        }
      })
    );
    const canonical = `https://github.com/${repository}.git`;
    const remote = yield* runGit(
      process,
      {
        args: ["remote", "set-url", "origin", canonical],
        command: "git",
        cwd: repoPath,
      },
      "remote set-url"
    );
    if (remote.exitCode !== 0) {
      return yield* Effect.fail(
        retryable(`could not set the credential-free origin for ${repository}`)
      );
    }
    const head = yield* shortHead(process, repoPath);
    yield* Console.log(`[prepare] cloned ${repository} @ ${head ?? "unknown"}`);
    return true;
  });

interface CheckoutContext {
  readonly cloneRef: string | null;
  readonly process: Process["Service"];
  readonly repoPath: string;
  readonly token: string | null;
}

const checkoutRef = (
  context: CheckoutContext
): Effect.Effect<
  string | null,
  PrepareError,
  FileSystem.FileSystem | Scope.Scope
> =>
  Effect.gen(function* checkoutRepairRef() {
    const { cloneRef, process, repoPath, token } = context;
    if (cloneRef === null) {
      return null;
    }
    const ref = `refs/heads/${cloneRef}`;
    yield* withGitAuth(token, (auth) =>
      Effect.gen(function* fetchRef() {
        const fetched = yield* runGit(
          process,
          {
            args: ["fetch", "-q", "--depth", CLONE_DEPTH, "origin", ref],
            command: "git",
            cwd: repoPath,
            env: auth.env,
            secrets: auth.secrets,
            timeoutMs: CLONE_TIMEOUT_MS,
          },
          `fetch of ${cloneRef}`
        ).pipe(Effect.option);
        const fetchOk = Option.isSome(fetched) && fetched.value.exitCode === 0;
        if (fetchOk) {
          return;
        }
        // The branch is gone when ls-remote cannot find the ref: the PR was
        // merged or closed while the repair queued, so no retry helps.
        const listed = yield* runGit(
          process,
          {
            args: ["ls-remote", "--exit-code", "origin", ref],
            command: "git",
            cwd: repoPath,
            env: auth.env,
            secrets: auth.secrets,
          },
          `ls-remote for ${cloneRef}`
        ).pipe(Effect.option);
        if (Option.isSome(listed) && listed.value.exitCode === 0) {
          return yield* Effect.fail(
            retryable(`fetch of ${cloneRef} failed (or stalled >30s)`)
          );
        }
        return yield* Effect.fail(
          cannotAttempt(
            `${cloneRef} is gone from origin (PR merged or closed?)`
          )
        );
      })
    );
    const checkout = yield* runGit(
      process,
      { args: ["checkout", "-q", "FETCH_HEAD"], command: "git", cwd: repoPath },
      "checkout"
    );
    if (checkout.exitCode !== 0) {
      return yield* Effect.fail(retryable(`could not check out ${cloneRef}`));
    }
    const head = yield* shortHead(process, repoPath);
    yield* Console.log(
      `[prepare] checked out ${cloneRef} @ ${head ?? "unknown"}`
    );
    return cloneRef;
  });

const syncSkills = (
  ref: string | null,
  dependencies: PrepareDependencies
): Effect.Effect<boolean, PrepareError> => {
  if (ref === null) {
    return Effect.succeed(false);
  }
  const sync = dependencies.syncSkills;
  if (sync === undefined) {
    return Effect.fail(
      cannotAttempt(
        "private skills sync failed; no skills sync implementation is configured"
      )
    );
  }
  return sync(ref).pipe(
    Effect.catchEager((error: SkillsSyncFailure) =>
      Effect.fail(
        cannotAttempt(
          `private skills sync failed${
            error.reason === null ? "" : ` (${error.reason})`
          }; check that the github-token Secret can read the skills repository`
        )
      )
    )
  );
};

export const prepare = (
  env: Readonly<Record<string, string | undefined>>,
  dependencies: PrepareDependencies = {}
): Effect.Effect<
  PrepareResult,
  PrepareError,
  Process | FileSystem.FileSystem
> =>
  Effect.scoped(
    Effect.gen(function* prepareWorker() {
      const config = yield* readConfig(env);
      const repository = yield* requireRepository(config.repository);
      const workDir = path.resolve(config.workDir ?? DEFAULT_WORK_DIR);
      const repoPath = path.join(workDir, "repo");
      const fs = yield* FileSystem.FileSystem;
      const process = yield* Process;
      const token = yield* readToken(fs, config);
      const cloneUrl =
        config.cloneUrl ?? `https://github.com/${repository}.git`;
      const cloned = yield* cloneIfNeeded({
        cloneUrl,
        fs,
        process,
        repoPath,
        repository,
        token,
        workDir,
      });
      const checkout = yield* checkoutRef({
        cloneRef: config.cloneRef,
        process,
        repoPath,
        token,
      });
      const head = yield* shortHead(process, repoPath);
      const skillsSynced = yield* syncSkills(config.skillsRef, dependencies);
      return {
        checkoutRef: checkout,
        cloned,
        head,
        repository,
        skillsSynced,
      } satisfies PrepareResult;
    })
  );

// The Effect entry point a CLI wraps: success leaves exitCode untouched, and a
// PrepareError is printed with its already-actionable line and its exit code.
export const runPrepare = (
  env: Readonly<Record<string, string | undefined>>,
  dependencies: PrepareDependencies = {}
): Effect.Effect<
  PrepareResult | null,
  never,
  Process | FileSystem.FileSystem
> =>
  prepare(env, dependencies).pipe(
    Effect.catchTag("PrepareError", (error) =>
      Console.error(`[prepare] ${error.message}`).pipe(
        Effect.flatMap(() =>
          Effect.sync(() => {
            process.exitCode = error.exitCode;
          })
        ),
        Effect.map(() => null)
      )
    )
  );
