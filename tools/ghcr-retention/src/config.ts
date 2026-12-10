import { Effect, Schema } from "effect";

import type { RetentionError } from "./errors.ts";
import { retentionError } from "./errors.ts";

// The script's settings: how many recent sha-tagged builds to keep, and
// whether the run deletes or only prints the plan. A scheduled run defaults
// to a dry run, exactly as before.
export interface RetentionSettings {
  readonly delete: boolean;
  readonly keep: number;
}

export const DEFAULT_KEEP = 20;

const Keep = Schema.NumberFromString.check(
  Schema.isInt(),
  Schema.isGreaterThan(0)
);

const decodeKeep = (
  env: Readonly<Record<string, string | undefined>>
): Effect.Effect<number, RetentionError> => {
  const raw = env.KEEP;
  // The shell treated an absent or empty KEEP as its default, so an empty
  // value must not become zero.
  if (raw === undefined || raw === "") {
    return Effect.succeed(DEFAULT_KEEP);
  }
  return Schema.decodeEffect(Keep)(raw).pipe(
    Effect.mapError(() =>
      retentionError("config", "KEEP must be a positive integer")
    )
  );
};

const decodeArgs = (
  args: readonly string[]
): Effect.Effect<boolean, RetentionError> => {
  const [first, ...rest] = args;
  if (first === undefined) {
    return Effect.succeed(false);
  }
  if (first === "--delete" && rest.length === 0) {
    return Effect.succeed(true);
  }
  return Effect.fail(
    retentionError("config", "usage: ghcr-retention [--delete]")
  );
};

export const decodeSettings = (
  env: Readonly<Record<string, string | undefined>>,
  args: readonly string[]
): Effect.Effect<RetentionSettings, RetentionError> =>
  Effect.gen(function* decodeSettingsProgram() {
    const keep = yield* decodeKeep(env);
    const deleteVersions = yield* decodeArgs(args);
    return { delete: deleteVersions, keep };
  });
