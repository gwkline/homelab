/* eslint-disable no-redeclare -- Effect v4 exposes a Schema value and its decoded type under one name; the redeclaration is the API, not a typo. */
import { Effect, FileSystem, Path, Schema } from "effect";
import { parse } from "yaml";

import type { PersonalSkillsError } from "./errors.ts";
import { personalSkillsError } from "./errors.ts";

export const Allow = Schema.Literals(["allow", "deny"]);
export type Allow = typeof Allow.Type;

export interface ManifestEntry {
  readonly allow: Allow;
  readonly files: readonly string[];
  readonly name: string;
}

// The manifest is the trust registry: only a name, the review flag and the
// reviewed files matter to the installer. `description` is allowed so a real
// manifest decodes, but it is not a trust decision.
const EntryRecord = Schema.Struct({
  allow: Schema.optional(Schema.Boolean),
  description: Schema.optional(Schema.String),
  files: Schema.optional(Schema.Array(Schema.String)),
  name: Schema.String,
});

const ManifestRecord = Schema.Struct({
  skills: Schema.Array(EntryRecord),
});

const manifestError = (message: string): PersonalSkillsError =>
  personalSkillsError("manifest", message);

const parseYaml = (text: string): Effect.Effect<unknown, PersonalSkillsError> =>
  Effect.try({
    catch: () => manifestError("skills.yaml is not valid YAML"),
    try: (): unknown => parse(text),
  });

const decodeManifest = Schema.decodeUnknownEffect(ManifestRecord);

export const manifestEntries = (
  dir: string
): Effect.Effect<
  readonly ManifestEntry[],
  PersonalSkillsError,
  FileSystem.FileSystem | Path.Path
> =>
  Effect.gen(function* manifest1() {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const file = path.join(dir, "skills.yaml");
    const text = yield* fs
      .readFileString(file)
      .pipe(
        Effect.mapError(() => manifestError(`skills.yaml missing at ${dir}`))
      );
    const parsed = yield* parseYaml(text);
    const decoded = yield* decodeManifest(parsed).pipe(
      Effect.mapError(() =>
        manifestError(
          "skills.yaml must be a `skills:` list of name/allow/files entries"
        )
      )
    );
    return decoded.skills.map((entry) => ({
      allow: entry.allow === true ? "allow" : "deny",
      files: entry.files ?? [],
      name: entry.name,
    }));
  });

// One line per entry, `<name> <allow|deny> [files...]`, the shape the shell
// tool's `manifest <dir>` subcommand printed and scripts/check-personal-skills.sh
// parses.
export const renderManifest = (entries: readonly ManifestEntry[]): string =>
  entries
    .map((entry) => `${entry.name} ${entry.allow} ${entry.files.join(" ")}`)
    .join("\n");
