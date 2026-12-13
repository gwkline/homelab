import type { CommandResult } from "@homelab/process/command";
import { Process } from "@homelab/process/process";
import { Effect, FileSystem, Option, Path } from "effect";

import type { Settings } from "./settings.ts";

export type CloneOutcome =
  | { readonly _tag: "ok"; readonly commit: string }
  | { readonly _tag: "error"; readonly message: string };

const SHA = /^[0-9a-f]{40}$/u;

const git = (
  args: readonly string[],
  env?: Readonly<Record<string, string>>
): Effect.Effect<CommandResult | null, never, Process> =>
  Effect.gen(function* git1() {
    const process = yield* Process;
    return yield* process
      .run({
        args: [...args],
        command: "git",
        ...(env === undefined ? {} : { env: { ...env } }),
      })
      .pipe(Effect.orElseSucceed(() => null));
  });

const failed = (message: string): CloneOutcome => ({
  _tag: "error",
  message,
});

const succeed = (commit: string): CloneOutcome => ({ _tag: "ok", commit });

// Only an http(s) remote needs the mounted token; a file:// fixture and ssh
// must not be forced to have one.
export const needsToken = (source: string): boolean =>
  source.startsWith("http://") || source.startsWith("https://");

const stripWhitespace = (value: string): string => value.replaceAll(/\s/gu, "");

// The mount is the contract (ADR-007 D5); the environment fallback keeps an
// existing laptop invocation working. The value is read here and never
// exported to a child: the askpass helper is its only consumer.
export const resolveToken = (
  settings: Settings
): Effect.Effect<Option.Option<string>, never, FileSystem.FileSystem> =>
  Effect.gen(function* git2() {
    const fs = yield* FileSystem.FileSystem;
    if (settings.githubTokenFile !== "") {
      const content = yield* fs
        .readFileString(settings.githubTokenFile)
        .pipe(Effect.orElseSucceed(() => ""));
      const token = stripWhitespace(content);
      if (token !== "") {
        return Option.some(token);
      }
    }
    return settings.githubToken === ""
      ? Option.none()
      : Option.some(settings.githubToken);
  });

const askpass = (
  dir: string,
  token: string
): Effect.Effect<
  Readonly<Record<string, string>>,
  never,
  FileSystem.FileSystem | Path.Path
> =>
  Effect.gen(function* git3() {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const tokenFile = path.join(dir, "token");
    const helper = path.join(dir, "askpass.sh");
    // The token goes to a 0600 file; the helper reads that file through an
    // environment variable holding only its path, so argv and the child's
    // environment never carry the value (the Process refusal rule).
    const body = [
      "#!/bin/sh",
      'case "$1" in',
      "  Username*) printf '%s' x-access-token ;;",
      '  Password*) cat -- "$SKILLS_ASKPASS_TOKEN" ;;',
      "esac",
      "",
    ].join("\n");
    const written = yield* Effect.gen(function* git4() {
      yield* fs.writeFileString(tokenFile, token, { mode: 0o600 });
      yield* fs.writeFileString(helper, body, { mode: 0o700 });
      return true;
    }).pipe(Effect.orElseSucceed(() => false));
    return written
      ? { GIT_ASKPASS: helper, SKILLS_ASKPASS_TOKEN: tokenFile }
      : {};
  });

export const resolveLocalCommit = (
  dir: string
): Effect.Effect<string, never, Process> =>
  Effect.gen(function* git5() {
    const result = yield* git(["-C", dir, "rev-parse", "HEAD"]);
    return result !== null && result.exitCode === 0
      ? result.stdout.trim()
      : "unknown";
  });

const cloneInto = (
  settings: Settings,
  work: string,
  env: Readonly<Record<string, string>>
): Effect.Effect<CloneOutcome, never, Process> =>
  Effect.gen(function* git6() {
    if (SHA.test(settings.ref)) {
      const initialized = yield* git(["init", "-q", work], env);
      if (initialized === null || initialized.exitCode !== 0) {
        return failed("git init failed");
      }
      yield* git(["-C", work, "remote", "add", "origin", settings.source], env);
      const fetched = yield* git(
        ["-C", work, "fetch", "-q", "--depth", "1", "origin", settings.ref],
        env
      );
      if (fetched === null || fetched.exitCode !== 0) {
        return failed(
          `git fetch ${settings.ref} failed (SHA reachable? token authorized for the skills repo?)`
        );
      }
      const checkedOut = yield* git(
        ["-C", work, "checkout", "-q", "FETCH_HEAD"],
        env
      );
      return checkedOut !== null && checkedOut.exitCode === 0
        ? succeed("")
        : failed("git checkout FETCH_HEAD failed");
    }
    const cloned = yield* git(
      [
        "clone",
        "-q",
        "--depth",
        "1",
        "--branch",
        settings.ref,
        settings.source,
        work,
      ],
      env
    );
    return cloned !== null && cloned.exitCode === 0
      ? succeed("")
      : failed(
          `git clone ${settings.source}@${settings.ref} failed (private? check the token secret)`
        );
  });

export const fetchPinned = (
  settings: Settings,
  token: Option.Option<string>,
  work: string
): Effect.Effect<
  CloneOutcome,
  never,
  Process | FileSystem.FileSystem | Path.Path
> =>
  Effect.gen(function* git7() {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const base = {
      GH_TOKEN: "",
      GITHUB_TOKEN: "",
      GIT_TERMINAL_PROMPT: "0",
    };
    const env = Option.isSome(token)
      ? { ...base, ...(yield* askpass(path.dirname(work), token.value)) }
      : base;
    yield* fs.makeDirectory(work, { recursive: true }).pipe(Effect.ignore);
    const cloned = yield* cloneInto(settings, work, env);
    if (cloned._tag === "error") {
      return cloned;
    }
    const head = yield* git(["-C", work, "rev-parse", "HEAD"], env);
    if (head === null || head.exitCode !== 0) {
      return failed("git rev-parse HEAD failed");
    }
    return succeed(head.stdout.trim());
  });
