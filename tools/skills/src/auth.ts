import { Effect, FileSystem, Option } from "effect";

import type { SkillsError } from "./errors.ts";
import type { SkillsSettings } from "./settings.ts";

// Only an http(s) remote needs a credential; a file:// fixture and an ssh
// remote must not be forced to have one.
export const needsToken = (repoUrl: string): boolean =>
  repoUrl.startsWith("http://") || repoUrl.startsWith("https://");

const stripWhitespace = (value: string): string => value.replaceAll(/\s/gu, "");

const fromFile = (
  tokenFile: string
): Effect.Effect<Option.Option<string>, SkillsError, FileSystem.FileSystem> =>
  Effect.gen(function* auth1() {
    const fs = yield* FileSystem.FileSystem;
    const exists = yield* fs
      .exists(tokenFile)
      .pipe(Effect.orElseSucceed(() => false));
    if (exists !== true) {
      return Option.none();
    }
    const content = yield* fs.readFileString(tokenFile).pipe(
      Effect.map((value) => stripWhitespace(value)),
      Effect.orElseSucceed(() => "")
    );
    return content === "" ? Option.none() : Option.some(content);
  });

// The mount is the contract (ADR-007 D5). The environment fallbacks keep an
// existing laptop invocation working, but the value is read here and never
// exported to a child: the askpass helper is the only consumer.
export const resolveToken = (
  settings: SkillsSettings
): Effect.Effect<Option.Option<string>, SkillsError, FileSystem.FileSystem> =>
  Effect.gen(function* auth2() {
    if (settings.githubTokenFile !== "") {
      const fileToken = yield* fromFile(settings.githubTokenFile);
      if (Option.isSome(fileToken)) {
        return fileToken;
      }
    }
    if (settings.githubToken !== "") {
      return Option.some(settings.githubToken);
    }
    return settings.ghToken === ""
      ? Option.none()
      : Option.some(settings.ghToken);
  });
