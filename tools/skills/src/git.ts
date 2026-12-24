import type { CommandResult } from "@homelab/process/command";
import { Process } from "@homelab/process/process";
import { Effect, FileSystem, Option, Path } from "effect";

import type { SkillsError, SkillsErrorKind } from "./errors.ts";
import { skillsError } from "./errors.ts";
import type { SkillsSettings } from "./settings.ts";

const tail = (text: string): string =>
  text.length <= 300 ? text : text.slice(-300);

const GIT_ENV = {
  GH_ENTERPRISE_TOKEN: "",
  GH_TOKEN: "",
  GITHUB_ENTERPRISE_TOKEN: "",
  GITHUB_TOKEN: "",
  GITHUB_TOKEN_FILE: "",
  GIT_ASKPASS: "",
  GIT_TERMINAL_PROMPT: "0",
  SKILLS_ASKPASS_TOKEN: "",
  SKILLS_AUTH_TOKEN: "",
  SKILLS_TOKEN_SESSION: "",
};

const run = (
  args: readonly string[],
  kind: SkillsErrorKind,
  label: string,
  env?: Readonly<Record<string, string>>
): Effect.Effect<CommandResult, SkillsError, Process> =>
  Effect.gen(function* git1() {
    const process = yield* Process;
    return yield* process
      .run({
        args: [...args],
        command: "git",
        env: { ...GIT_ENV, ...env },
      })
      .pipe(
        Effect.mapError((error) =>
          skillsError(kind, `${label} failed: ${error.message}`)
        )
      );
  });

const detail = (result: CommandResult): string => {
  const stderr = tail(result.stderr).trim();
  return stderr === "" ? `exit ${result.exitCode}` : stderr;
};

const expect = (
  result: CommandResult,
  kind: SkillsErrorKind,
  label: string
): Effect.Effect<CommandResult, SkillsError> =>
  result.exitCode === 0
    ? Effect.succeed(result)
    : Effect.fail(skillsError(kind, `${label} failed: ${detail(result)}`));

const git = (
  args: readonly string[],
  kind: SkillsErrorKind,
  label: string,
  env?: Readonly<Record<string, string>>
): Effect.Effect<CommandResult, SkillsError, Process> =>
  Effect.flatMap(run(args, kind, label, env), (result) =>
    expect(result, kind, label)
  );

const tokenFile = (dir: string, makePath: Path.Path): string =>
  makePath.join(dir, "token");

const askpass = (dir: string, makePath: Path.Path): string =>
  makePath.join(dir, "askpass.sh");

const writeAskpass = (
  dir: string,
  token: string
): Effect.Effect<string, SkillsError, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* git2() {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const tokenPath = tokenFile(dir, path);
    const helper = askpass(dir, path);
    yield* fs
      .writeFileString(tokenPath, token, { mode: 0o600 })
      .pipe(
        Effect.mapError(() => skillsError("fetch", "cannot write token file"))
      );
    const body = [
      "#!/bin/sh",
      'case "$1" in',
      "  Username*) printf '%s' x-access-token ;;",
      '  Password*) cat -- "$SKILLS_ASKPASS_TOKEN" ;;',
      "esac",
      "",
    ].join("\n");
    yield* fs
      .writeFileString(helper, body, { mode: 0o700 })
      .pipe(
        Effect.mapError(() =>
          skillsError("fetch", "cannot write askpass helper")
        )
      );
    return helper;
  });

const fetchWithAskpass = (
  settings: SkillsSettings,
  repo: string,
  token: Option.Option<string>
): Effect.Effect<
  CommandResult,
  SkillsError,
  Process | FileSystem.FileSystem | Path.Path
> =>
  Effect.scoped(
    Effect.gen(function* git3() {
      const fs = yield* FileSystem.FileSystem;
      const env: Record<string, string> = {};
      if (Option.isSome(token)) {
        const path = yield* Path.Path;
        const dir = yield* fs
          .makeTempDirectoryScoped({ prefix: "skills-sync-askpass-" })
          .pipe(
            Effect.mapError(() =>
              skillsError("fetch", "cannot create the askpass directory")
            )
          );
        const helper = yield* writeAskpass(dir, token.value);
        env.GIT_ASKPASS = helper;
        env.SKILLS_ASKPASS_TOKEN = tokenFile(dir, path);
      }
      return yield* git(
        ["-C", repo, "fetch", "-q", "--depth", "1", "origin", settings.ref],
        "fetch",
        `fetch of ${settings.ref} from ${settings.repoUrl}`,
        env
      );
    })
  );

export const fetchRepo = (
  settings: SkillsSettings,
  token: Option.Option<string>
): Effect.Effect<
  string,
  SkillsError,
  Process | FileSystem.FileSystem | Path.Path
> =>
  Effect.gen(function* git4() {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const repo = settings.workdir;
    yield* fs
      .remove(repo, { force: true, recursive: true })
      .pipe(
        Effect.mapError(() => skillsError("fetch", `cannot clear ${repo}`))
      );
    yield* fs
      .makeDirectory(repo, { recursive: true })
      .pipe(
        Effect.mapError(() => skillsError("fetch", `cannot create ${repo}`))
      );
    yield* git(["init", "-q", repo], "fetch", "git init").pipe(
      Effect.mapError(() =>
        skillsError("fetch", `git init failed in ${repo} (git missing?)`)
      )
    );
    yield* git(
      ["-C", repo, "remote", "add", "origin", settings.repoUrl],
      "fetch",
      `git remote add for ${settings.repoUrl}`
    );
    yield* fetchWithAskpass(settings, repo, token);
    yield* git(
      ["-C", repo, "checkout", "-q", "--detach", "FETCH_HEAD"],
      "fetch",
      `checkout of ${settings.ref}`
    );
    return path.join(repo, settings.srcPrefix);
  });

export const resolveHead = (
  workdir: string
): Effect.Effect<string, SkillsError, Process> =>
  git(
    ["-C", workdir, "rev-parse", "HEAD"],
    "verify",
    "git rev-parse HEAD"
  ).pipe(Effect.map((result) => result.stdout.trim()));

export const resolvedSource = (workdir: string, srcPrefix: string): string =>
  `${workdir}/${srcPrefix}`;
