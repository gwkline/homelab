import { Effect, FileSystem, Option, Schema } from "effect";

const Status = Schema.fromJsonString(
  Schema.Struct({
    commit: Schema.optional(Schema.String),
    error: Schema.optional(Schema.String),
    ok: Schema.optional(Schema.Boolean),
    ref: Schema.optional(Schema.String),
    time: Schema.optional(Schema.String),
  })
);

// Whether the last skills sync left a healthy state, as one log line.
export const skillsStatusLine = (
  statusFile: string
): Effect.Effect<string, never, FileSystem.FileSystem> =>
  Effect.gen(function* skillsStatusProgram() {
    const fs = yield* FileSystem.FileSystem;
    const exists = yield* fs
      .exists(statusFile)
      .pipe(Effect.orElseSucceed(() => false));
    if (!exists) {
      return "WARNING: skills-sync: no status file — skills were never synced this pod's lifetime";
    }
    const status = yield* fs.readFileString(statusFile).pipe(
      Effect.flatMap(Schema.decodeEffect(Status)),
      Effect.asSome,
      Effect.orElseSucceed(() => Option.none())
    );
    if (Option.isNone(status)) {
      return `WARNING: skills-sync: unreadable status: ${statusFile}`;
    }
    const { commit, error, ok, ref, time } = status.value;
    return ok === true
      ? `skills-sync: OK ref=${ref} commit=${commit?.slice(0, 7)} at ${time}`
      : `WARNING: skills-sync STALE — last sync FAILED at ${time}: ${error?.slice(0, 300) ?? ""}`;
  });
