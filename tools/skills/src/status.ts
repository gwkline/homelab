import { DateTime, Effect, FileSystem, Path, Schema } from "effect";

import type { SkillsError } from "./errors.ts";
import { skillsError } from "./errors.ts";
import type { SkillsSettings } from "./settings.ts";

// The status file is the pod's only durable answer: the sync must degrade to
// a readable {ok:false,error} record instead of failing the init container
// silently, so every field except the two required ones is present only when
// the stage that owns it ran.
export const StatusRecord = Schema.Struct({
  commit: Schema.String,
  error: Schema.optional(Schema.String),
  ok: Schema.Boolean,
  ref: Schema.String,
  skills: Schema.optional(Schema.Int),
  target: Schema.optional(Schema.String),
  time: Schema.String,
});
export type Status = typeof StatusRecord.Type;

export const statusPath = (
  settings: SkillsSettings,
  makePath: Path.Path
): string =>
  settings.statusFile === ""
    ? makePath.join(
        makePath.dirname(settings.target),
        "skills-sync",
        "status.json"
      )
    : settings.statusFile;

// A message that reaches a single-line JSON record must not carry a quote,
// a backslash or a control character; 500 characters is the same bound the
// shell tool used so a chatty git stderr cannot fill the status file.
const FIRST_PRINTABLE = 0x20;

export const cleanMessage = (message: string): string =>
  [...message.replaceAll(/["\\]/gu, "")]
    .filter((character) => (character.codePointAt(0) ?? 0) >= FIRST_PRINTABLE)
    .join("")
    .slice(0, 500);

const encodeStatus = Schema.encodeEffect(Schema.fromJsonString(StatusRecord));

const isMissing = (error: { readonly reason?: unknown }): boolean =>
  typeof error.reason === "object" &&
  error.reason !== null &&
  "_tag" in error.reason &&
  error.reason._tag === "NotFound";

const write = (
  statusFile: string,
  status: Status
): Effect.Effect<string, SkillsError, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* status1() {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const encoded = yield* encodeStatus(status).pipe(
      Effect.mapError(() =>
        skillsError("decode", "the status record did not match its schema")
      )
    );
    yield* fs
      .makeDirectory(path.dirname(statusFile), { recursive: true })
      .pipe(
        Effect.mapError(() =>
          skillsError("status", `cannot create ${path.dirname(statusFile)}`)
        )
      );
    yield* fs
      .writeFileString(statusFile, `${encoded}\n`)
      .pipe(
        Effect.catch((error) =>
          isMissing(error)
            ? Effect.fail(
                skillsError(
                  "status",
                  `cannot write ${statusFile}: missing path`
                )
              )
            : Effect.fail(skillsError("status", `cannot write ${statusFile}`))
        )
      );
    return encoded;
  });

export const writeSuccess = (
  settings: SkillsSettings,
  commit: string,
  skillCount: number
): Effect.Effect<string, SkillsError, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* status2() {
    const path = yield* Path.Path;
    const time = DateTime.formatIso(yield* DateTime.now);
    return yield* write(statusPath(settings, path), {
      commit,
      ok: true,
      ref: settings.ref,
      skills: skillCount,
      target: settings.target,
      time,
    });
  });

export const writeFailure = (
  settings: SkillsSettings,
  message: string
): Effect.Effect<string, SkillsError, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* status3() {
    const path = yield* Path.Path;
    const time = DateTime.formatIso(yield* DateTime.now);
    return yield* write(statusPath(settings, path), {
      commit: "",
      error: cleanMessage(message),
      ok: false,
      ref: settings.ref,
      target: settings.target,
      time,
    });
  });
