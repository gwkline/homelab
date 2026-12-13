import { expectSuccess, Process } from "@homelab/process/process";
import { Effect, FileSystem, Option, Schema } from "effect";

import type { WorkspaceSettings } from "./config.ts";
import type { WorkspaceError } from "./errors.ts";
import { workspaceError } from "./errors.ts";

// The port of apps/shared/workspace-lib.sh's `setup_git_auth` and
// `setup_gh_cli`. A token never enters argv or a URL: git asks the helper for
// it, and the global credential helper reads the mounted file when git uses
// it, so a rotated Secret is picked up without restarting the pod.

export const GIT_ASKPASS = "GIT_ASKPASS";

// The old library chmodded the askpass file 700 before exporting it.
const ASKPASS_MODE = 0o700;

// What setup leaves for the caller to apply to its environment. `environment`
// holds only the helper's path, never the token, and `askpass` is absent when
// there was no token to install.
export const GitAuthSetupSchema = Schema.Struct({
  askpass: Schema.optional(Schema.String),
  credentialHelper: Schema.optional(Schema.String),
  environment: Schema.Record(Schema.String, Schema.String),
});
export type GitAuthSetup = typeof GitAuthSetupSchema.Type;

// The exact helper the old library generated. `$1` is git's prompt; the
// username is fixed because GitHub accepts any username with a PAT in the
// password position.
export const askpassScript = (token: string): string =>
  `${[
    "#!/bin/sh",
    'case "$1" in',
    '  Username*) echo "x-access-token" ;;',
    '  Password*) cat <<"__TOK__"',
    token,
    "__TOK__",
    "  ;;",
    "esac",
  ].join("\n")}\n`;

export const credentialHelper = (tokenFile: string): string =>
  `!f() { echo username=x-access-token; echo password=$(cat "${tokenFile}"); }; f`;

// `$(cat file)` in the shell drops the file's trailing newlines. An empty
// result is not "fall back to the environment": a readable token file is the
// answer even when it is empty, which is how an unset Secret disables auth.
const stripTrailingNewlines = (value: string): string =>
  value.replace(/\n+$/u, "");

type TokenSource = "environment" | "file" | "none";

interface ResolvedToken {
  readonly source: TokenSource;
  readonly value: Option.Option<string>;
}

const isReadable = (fs: FileSystem.FileSystem, path: string) =>
  fs.access(path, { readable: true }).pipe(
    Effect.as(true),
    Effect.orElseSucceed(() => false)
  );

const readTokenFile = (
  fs: FileSystem.FileSystem,
  path: string
): Effect.Effect<Option.Option<string>> =>
  Effect.gen(function* readTokenFileProgram() {
    if (!(yield* isReadable(fs, path))) {
      return Option.none<string>();
    }
    const content = yield* fs.readFileString(path).pipe(Effect.option);
    return Option.some(
      Option.isSome(content) ? stripTrailingNewlines(content.value) : ""
    );
  });

const resolveToken = (
  fs: FileSystem.FileSystem,
  settings: WorkspaceSettings
): Effect.Effect<ResolvedToken> =>
  Effect.gen(function* resolveTokenProgram() {
    if (settings.tokenFile !== undefined) {
      const fromFile = yield* readTokenFile(fs, settings.tokenFile);
      if (Option.isSome(fromFile)) {
        return { source: "file", value: fromFile };
      }
    }
    return settings.token === undefined
      ? { source: "none", value: Option.none() }
      : { source: "environment", value: Option.some(settings.token) };
  });

export const setupGitAuth = (
  settings: WorkspaceSettings
): Effect.Effect<
  GitAuthSetup,
  WorkspaceError,
  FileSystem.FileSystem | Process
> =>
  Effect.gen(function* setupGitAuthProgram() {
    const fs = yield* FileSystem.FileSystem;
    const process = yield* Process;
    const token = yield* resolveToken(fs, settings);
    if (Option.isNone(token.value) || token.value.value.length === 0) {
      return { environment: {} };
    }
    const askpass = yield* fs
      .makeTempFile({ prefix: "homelab-git-askpass-" })
      .pipe(
        Effect.mapError(() =>
          workspaceError("io", "cannot create the git askpass helper")
        )
      );
    yield* fs
      .writeFileString(askpass, askpassScript(token.value.value), {
        mode: ASKPASS_MODE,
      })
      .pipe(
        Effect.mapError(() =>
          workspaceError("io", "cannot write the git askpass helper")
        )
      );
    yield* fs
      .chmod(askpass, ASKPASS_MODE)
      .pipe(
        Effect.mapError(() =>
          workspaceError("io", "cannot make the git askpass helper private")
        )
      );
    const environment: Record<string, string> = { [GIT_ASKPASS]: askpass };
    if (token.source === "file" && settings.tokenFile !== undefined) {
      const helper = credentialHelper(settings.tokenFile);
      yield* process
        .run({
          args: [
            "config",
            "--global",
            "credential.https://github.com.helper",
            helper,
          ],
          command: "git",
        })
        .pipe(
          Effect.flatMap(expectSuccess),
          Effect.mapError(() =>
            workspaceError("git", "git config --global did not succeed")
          )
        );
      return { askpass, credentialHelper: helper, environment };
    }
    return { askpass, environment };
  });

// `setup_gh_cli` replaced GH_TOKEN only when a writer token was mounted; with
// none it left whatever the pod injected alone. An empty readable file means
// "set it empty", the same as the shell's `$(cat ...)`.
export const setupGhCli = (
  settings: WorkspaceSettings
): Effect.Effect<Option.Option<string>, never, FileSystem.FileSystem> =>
  Effect.gen(function* setupGhCliProgram() {
    const fs = yield* FileSystem.FileSystem;
    if (settings.writerTokenFile === undefined) {
      return Option.none<string>();
    }
    if (!(yield* isReadable(fs, settings.writerTokenFile))) {
      return Option.none<string>();
    }
    const content = yield* fs
      .readFileString(settings.writerTokenFile)
      .pipe(Effect.option);
    return Option.some(
      Option.isSome(content) ? stripTrailingNewlines(content.value) : ""
    );
  });
