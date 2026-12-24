import { Process } from "@homelab/process/process";
import { Effect, FileSystem, Path, Schema } from "effect";

import type { WorkspaceSettings } from "./config.ts";
import type { WorkspaceError } from "./errors.ts";
import { workspaceError } from "./errors.ts";

// The port of apps/shared/workspace-lib.sh's `sync_repos`. A repo that is
// already cloned is fast-forwarded and never rewritten; any git failure is a
// report line, not a thrown error, because the old library kept going with
// whatever copy it had.

export const REPOS_DIRECTORY = "repos";
const DEFAULT_REPO_TIMEOUT_MS = 600_000;

// Which git command the result came from, so the report can keep the old
// library's two-line failure output without re-deriving it.
export const RepoActionSchema = Schema.Literals(["clone", "pull"]);
export type RepoAction = typeof RepoActionSchema.Type;

export const RepoOutcomeSchema = Schema.Literals(["failed", "succeeded"]);
export type RepoOutcome = typeof RepoOutcomeSchema.Type;

export const RepoResultSchema = Schema.Struct({
  action: RepoActionSchema,
  name: Schema.String,
  outcome: RepoOutcomeSchema,
  url: Schema.String,
});
export type RepoResult = typeof RepoResultSchema.Type;
export type RepoOperation = Omit<RepoResult, "outcome">;

export const RepoReportSchema = Schema.Struct({
  directory: Schema.String,
  results: Schema.Array(RepoResultSchema),
});
export type RepoReport = typeof RepoReportSchema.Type;

const isGitDirectory = (
  fs: FileSystem.FileSystem,
  destination: string,
  path: Path.Path
): Effect.Effect<boolean> =>
  fs.stat(path.join(destination, ".git")).pipe(
    Effect.map((info) => info.type === "Directory"),
    Effect.orElseSucceed(() => false)
  );

// `git -C ... pull` and `git clone ...` exit non-zero for ordinary answers
// (diverged branch, auth refusal), and the old library logged those and kept
// the existing tree. A spawn failure is treated the same way here.
const succeeded = (
  process: Process["Service"],
  args: readonly string[],
  timeoutMs: number
): Effect.Effect<boolean> =>
  process.run({ args, command: "git", timeoutMs }).pipe(
    Effect.map((result) => result.exitCode === 0),
    Effect.orElseSucceed(() => false)
  );

export const syncRepos = (
  settings: WorkspaceSettings,
  {
    timeoutMs = DEFAULT_REPO_TIMEOUT_MS,
    onStart = () => Effect.void,
    onResult = () => Effect.void,
  }: {
    readonly timeoutMs?: number;
    readonly onStart?: (operation: RepoOperation) => Effect.Effect<void>;
    readonly onResult?: (result: RepoResult) => Effect.Effect<void>;
  } = {}
): Effect.Effect<
  RepoReport,
  WorkspaceError,
  FileSystem.FileSystem | Path.Path | Process
> =>
  Effect.gen(function* syncReposProgram() {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const process = yield* Process;
    const directory = path.join(settings.dataDir, REPOS_DIRECTORY);
    yield* fs
      .makeDirectory(directory, { recursive: true })
      .pipe(
        Effect.mapError(() =>
          workspaceError("io", "cannot create the workspace repos directory")
        )
      );
    const results: RepoResult[] = [];
    for (const url of settings.repos) {
      const name = path.basename(url, ".git");
      const destination = path.join(directory, name);
      const existing = yield* isGitDirectory(fs, destination, path);
      const operation: RepoOperation = {
        action: existing ? "pull" : "clone",
        name,
        url,
      };
      yield* onStart(operation);
      const ok = yield* succeeded(
        process,
        existing
          ? ["-C", destination, "pull", "--ff-only"]
          : ["clone", url, destination],
        timeoutMs
      );
      const result: RepoResult = {
        ...operation,
        outcome: ok ? "succeeded" : "failed",
      };
      results.push(result);
      yield* onResult(result);
    }
    return { directory, results };
  });
