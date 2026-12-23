import type { Process } from "@homelab/process/process";
import { Effect, Option, Path } from "effect";
import type { FileSystem } from "effect";

import { needsToken, resolveToken } from "./auth.ts";
import type { SkillsError } from "./errors.ts";
import { skillsError } from "./errors.ts";
import { fetchRepo, resolveHead } from "./git.ts";
import { decodeSettings } from "./settings.ts";
import type { SkillsSettings } from "./settings.ts";
import { statusPath, writeFailure, writeSuccess } from "./status.ts";
import { countSkills, linkGenerated, stage, swap } from "./store.ts";

export interface SyncOutcome {
  readonly commit: string;
  readonly ref: string;
  readonly removed: readonly string[];
  readonly skillCount: number;
  readonly statusFile: string;
  readonly statusLine: string;
  readonly target: string;
  readonly warnings: readonly string[];
}

const COMMIT = /^[0-9a-f]{40}$/u;

const verifyPin = (
  ref: string,
  commit: string
): Effect.Effect<void, SkillsError> => {
  const resolved = commit.toLowerCase();
  if (!COMMIT.test(resolved)) {
    return Effect.fail(
      skillsError(
        "verify",
        `fetched repo has no usable commit (ref ${ref} did not resolve)`
      )
    );
  }
  const requested = ref.toLowerCase();
  return requested.length === 40 && requested !== resolved
    ? Effect.fail(
        skillsError(
          "verify",
          `pinned commit mismatch: requested ${ref}, resolved ${commit}`
        )
      )
    : Effect.void;
};

export const skillsMain = (
  settings: SkillsSettings
): Effect.Effect<
  SyncOutcome,
  SkillsError,
  Process | FileSystem.FileSystem | Path.Path
> =>
  Effect.gen(function* sync1() {
    const path = yield* Path.Path;
    const token = yield* resolveToken(settings);
    if (needsToken(settings.repoUrl) && Option.isNone(token)) {
      return yield* skillsError(
        "auth",
        `no credentials for ${settings.repoUrl} (set GITHUB_TOKEN_FILE, GITHUB_TOKEN, or GH_TOKEN)`
      );
    }
    const effective = needsToken(settings.repoUrl)
      ? token
      : Option.none<string>();
    const source = yield* fetchRepo(settings, effective);
    const commit = yield* resolveHead(settings.workdir);
    yield* verifyPin(settings.ref, commit);
    const staged = yield* stage(settings, source, commit);
    yield* swap(settings.target, staged.staging);
    const skillCount = yield* countSkills(settings.target);
    const statusLine = yield* writeSuccess(settings, commit, skillCount);

    const warnings = [...staged.warnings];
    const removed: string[] = [];
    for (const linkDir of settings.linkDirs) {
      const linked = yield* linkGenerated(settings.target, linkDir).pipe(
        Effect.catch((error) =>
          Effect.succeed({ removed: [], warnings: [error.message] })
        )
      );
      warnings.push(...linked.warnings);
      removed.push(...linked.removed);
    }
    return {
      commit,
      ref: settings.ref,
      removed,
      skillCount,
      statusFile: statusPath(settings, path),
      statusLine,
      target: settings.target,
      warnings,
    };
  });

const failureStatus =
  (settings: SkillsSettings) =>
  (
    error: SkillsError
  ): Effect.Effect<void, never, FileSystem.FileSystem | Path.Path> =>
    Effect.ignore(writeFailure(settings, error.message));

const runWithSettings = (
  settings: SkillsSettings
): Effect.Effect<
  SyncOutcome,
  SkillsError,
  Process | FileSystem.FileSystem | Path.Path
> => skillsMain(settings).pipe(Effect.tapError(failureStatus(settings)));

export const runFromEnv = (
  env: Readonly<Record<string, string | undefined>>
): Effect.Effect<
  SyncOutcome,
  SkillsError,
  Process | FileSystem.FileSystem | Path.Path
> =>
  Effect.gen(function* sync2() {
    const settings = yield* decodeSettings(env);
    return yield* runWithSettings(settings);
  });
