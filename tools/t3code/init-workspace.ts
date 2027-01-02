import path from "node:path";

import type { Process } from "@homelab/process/process";
import {
  Console,
  Data,
  Effect,
  FileSystem,
  Option,
  Result,
  Schema,
} from "effect";
import type { Path } from "effect";

import type { WorkspaceSettings } from "../workspace/src/workspace.ts";
import {
  decodeSettings,
  formatSyncReport,
  setupGhCli,
  setupGitAuth,
  syncRepos,
} from "../workspace/src/workspace.ts";
import type { AgentStateOperations } from "./agent-state-io.ts";
import { agentStateRestore, agentStateSave } from "./agent-state.ts";

export const DEFAULT_HOME_DIR = "/home/node";
export const AGENT_STATE_DIRECTORY = "agent-state";
export const DEFAULT_AGENT_STATE_LOCK = "/tmp/agent-state.lock";

// Leave a minute of the five-minute startup probe for other startup work.
const REPO_SYNC_BUDGET_MS = 4 * 60 * 1000;

export const InitErrorKindSchema = Schema.Literals([
  "decode",
  "io",
  "workspace",
]);
export type InitErrorKind = typeof InitErrorKindSchema.Type;

// Messages name the operation and, at worst, a path the caller already
// supplied. They never carry a token or a child's captured output.
export class InitError extends Data.TaggedError("InitError")<{
  readonly kind: InitErrorKind;
  readonly message: string;
}> {}

const initError = (kind: InitErrorKind, message: string): InitError =>
  new InitError({ kind, message });

export const SaveOutcomeSchema = Schema.Literals([
  "disabled",
  "failed",
  "saved",
]);
export type SaveOutcome = typeof SaveOutcomeSchema.Type;

const RawEnvironment = Schema.Struct({
  AGENT_STATE_LOCK: Schema.optional(Schema.String),
  HOME: Schema.optional(Schema.String),
});

export interface InitSettings {
  readonly dataDir: string;
  readonly gitAskpassDirectory?: string | undefined;
  readonly homeDir: string;
  // The save lock is injectable so a test never has to claim the pod's fixed
  // path; the entrypoint decodes the same default the shell used.
  readonly lockPath: string;
  readonly stateDir: string;
  readonly workspace: WorkspaceSettings;
}

// The old entrypoint hardcoded /home/node for agent state but read $HOME for
// the CLI config files. The image sets HOME to the same directory, so one
// decoded home keeps a restore and a later write from pointing at different
// trees when HOME is absent in a test.
export const decodeInitEnvironment = (
  environment: Readonly<Record<string, string | undefined>>
): Effect.Effect<InitSettings, InitError> =>
  Effect.gen(function* decodeInitEnvironmentProgram() {
    const workspace = yield* decodeSettings(environment).pipe(
      Effect.mapError(() =>
        initError("decode", "the workspace environment is invalid")
      )
    );
    const raw = yield* Schema.decodeEffect(RawEnvironment)(environment).pipe(
      Effect.mapError(() =>
        initError("decode", "the workspace environment is invalid")
      )
    );
    const homeDir =
      raw.HOME === undefined || raw.HOME.length === 0
        ? DEFAULT_HOME_DIR
        : raw.HOME;
    return {
      dataDir: workspace.dataDir,
      gitAskpassDirectory:
        environment.WORK_RESOURCE_GUARD === "1" &&
        environment.WORK_RESOURCE_SCOPE === "work" &&
        environment.WORK_SCRATCH_DIR
          ? homeDir
          : undefined,
      homeDir,
      lockPath: raw.AGENT_STATE_LOCK || DEFAULT_AGENT_STATE_LOCK,
      stateDir: path.join(workspace.dataDir, AGENT_STATE_DIRECTORY),
      workspace,
    };
  });

const lstatType = (
  fs: FileSystem.FileSystem,
  where: string
): Effect.Effect<FileSystem.File.Type | undefined> =>
  fs.lstat(where).pipe(
    Effect.map((info) => info.type),
    Effect.option,
    Effect.map(Option.getOrUndefined)
  );

// Older images symlinked the whole opencode share directory onto the PVC.
// A restore must write into a real directory, so the link is removed first;
// an ordinary directory or file is left for the restore to reconcile.
const removeSymlinkedShare = (
  fs: FileSystem.FileSystem,
  homeDir: string
): Effect.Effect<void, InitError> =>
  Effect.gen(function* removeSymlinkedShareProgram() {
    const share = path.join(homeDir, ".local", "share", "opencode");
    if ((yield* lstatType(fs, share)) !== "SymbolicLink") {
      return;
    }
    yield* fs
      .remove(share, { force: true })
      .pipe(
        Effect.mapError(() =>
          initError("io", "cannot replace the symlinked opencode share")
        )
      );
  });

// A lock directory is the save's mutex. A killed process can leave one
// behind, and the next save would then wait forever, so the old entrypoint
// cleared it before restoring. `rmdir` only ever removed an empty directory;
// a non-empty one is left alone and reported by the save instead.
const removeStaleLock = (
  fs: FileSystem.FileSystem,
  lockPath: string
): Effect.Effect<void> =>
  Effect.gen(function* removeStaleLockProgram() {
    if ((yield* lstatType(fs, lockPath)) !== "Directory") {
      return;
    }
    yield* fs.remove(lockPath, { force: true }).pipe(Effect.ignore);
  });

interface RestoredState {
  readonly savesEnabled: boolean;
  readonly warnings: readonly string[];
}

const restoreState = (
  settings: InitSettings
): Effect.Effect<
  RestoredState,
  InitError,
  FileSystem.FileSystem | AgentStateOperations
> =>
  Effect.gen(function* restoreStateProgram() {
    const fs = yield* FileSystem.FileSystem;
    yield* removeSymlinkedShare(fs, settings.homeDir);
    yield* removeStaleLock(fs, settings.lockPath);
    const restored = yield* Effect.result(
      agentStateRestore({
        home: settings.homeDir,
        stateDir: settings.stateDir,
      })
    );
    if (Result.isSuccess(restored)) {
      return { savesEnabled: true, warnings: [] };
    }
    // Saving after a failed restore would mirror the partial copy over the
    // good one on the PVC, so this boot stays read-only for agent state.
    return {
      savesEnabled: false,
      warnings: [
        `[t3code] WARNING: agent-state restore failed; state will NOT be saved this boot (${settings.stateDir} untouched)`,
      ],
    };
  });

const syncRepositories = (
  workspace: WorkspaceSettings
): Effect.Effect<
  readonly string[],
  InitError,
  FileSystem.FileSystem | Path.Path | Process
> =>
  syncRepos(workspace, { timeoutMs: REPO_SYNC_BUDGET_MS }).pipe(
    Effect.mapError(() =>
      initError("workspace", "cannot synchronise the workspace repositories")
    ),
    Effect.map((report) => formatSyncReport(report)),
    Effect.timeoutOrElse({
      duration: REPO_SYNC_BUDGET_MS,
      orElse: () =>
        Effect.succeed([
          "[workspace] WARN: repository sync exceeded the startup budget, continuing with available checkouts",
        ]),
    })
  );

// The old entrypoint exported GIT_ASKPASS into its own environment because
// the workspace sync it runs next inherits that environment when it spawns
// git. Only the helper's path travels; the token stays inside the temporary
// file the workspace module wrote.
const applyGitEnvironment = (
  environment: Readonly<Record<string, string>>
): Effect.Effect<void> =>
  Effect.sync(() => {
    for (const [name, value] of Object.entries(environment)) {
      process.env[name] = value;
    }
  });

export const WorkspaceInitSchema = Schema.Struct({
  repositoryLines: Schema.Array(Schema.String),
  savesEnabled: Schema.Boolean,
  warnings: Schema.Array(Schema.String),
});
export type WorkspaceInit = typeof WorkspaceInitSchema.Type;

export const initialiseWorkspace = <R>(
  settings: InitSettings,
  linkSkills: Effect.Effect<void, never, R>
): Effect.Effect<
  WorkspaceInit,
  InitError,
  FileSystem.FileSystem | Path.Path | Process | AgentStateOperations | R
> =>
  Effect.gen(function* initialiseWorkspaceProgram() {
    const reader = yield* setupGhCli({
      ...settings.workspace,
      writerTokenFile: settings.workspace.tokenFile,
    });
    if (Option.isSome(reader)) {
      yield* applyGitEnvironment({
        GH_TOKEN: reader.value,
        GITHUB_TOKEN: reader.value,
      });
    }
    // The home root is container-local even when its .t3 subtree and /tmp
    // are on the scratch PVC. A helper that embeds a token must not live there.
    const auth = yield* setupGitAuth(
      settings.workspace,
      settings.gitAskpassDirectory
    ).pipe(
      Effect.mapError(() =>
        initError("workspace", "cannot set up git authentication")
      )
    );
    yield* applyGitEnvironment(auth.environment);
    const writer = yield* setupGhCli(settings.workspace);
    if (Option.isSome(writer)) {
      yield* applyGitEnvironment({ GH_TOKEN: writer.value });
    }
    const state = yield* restoreState(settings);
    for (const warning of state.warnings) {
      yield* Console.error(warning);
    }
    yield* linkSkills;
    const repositoryLines = yield* syncRepositories(settings.workspace);
    return { ...state, repositoryLines };
  });

// Port of the shell's `save_state`: when the restore failed this boot, a
// save is skipped rather than allowed to copy a partial home over the PVC.
// A save failure is reported, never fatal: the pod keeps serving with the
// last good copy, as the old warning-only path did.
export const saveWorkspaceState = (
  settings: InitSettings,
  savesEnabled: boolean
): Effect.Effect<
  SaveOutcome,
  never,
  FileSystem.FileSystem | AgentStateOperations
> =>
  savesEnabled
    ? Effect.result(
        agentStateSave({
          home: settings.homeDir,
          lockPath: settings.lockPath,
          stateDir: settings.stateDir,
        })
      ).pipe(
        Effect.map((saved) => (Result.isSuccess(saved) ? "saved" : "failed"))
      )
    : Effect.succeed("disabled");
