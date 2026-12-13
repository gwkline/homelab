import { Effect, FileSystem, Path, Schema } from "effect";

import type { Settings } from "./settings.ts";
import { Mode } from "./settings.ts";

// The status file is the pod's durable answer: the installer degrades to a
// readable {ok:false,errors:[...]} record instead of failing the init
// container, so every field is present even when nothing was installed.
export const StatusRecord = Schema.Struct({
  adapters: Schema.String,
  commit: Schema.String,
  errors: Schema.Array(Schema.String),
  installed: Schema.Array(Schema.String),
  mode: Mode,
  ok: Schema.Boolean,
  ref: Schema.String,
  rejected: Schema.Array(Schema.String),
  skipped: Schema.Array(Schema.String),
  source: Schema.String,
  time: Schema.String,
});
export type Status = typeof StatusRecord.Type;

export interface StatusResult {
  readonly file: string;
  readonly warning: string | null;
}

export const statusFile = (settings: Settings, makePath: Path.Path): string =>
  makePath.join(settings.stateDir, "status.json");

const encodeStatus = Schema.encodeEffect(StatusRecord);

const quote = (value: string): string => JSON.stringify(value);

const list = (values: readonly string[]): string =>
  `[${values.map((value) => quote(value)).join(", ")}]`;

// The old status.json kept each list on one line; consumers and the shell
// check read field values rather than a pretty-print shape, so a byte-shaped
// port keeps the same layout. Built at module scope so the serialisation
// stays out of Effect code; the value is already schema-encoded.
const serialize = (value: Status): string =>
  [
    "{",
    `  "time": ${quote(value.time)},`,
    `  "ok": ${value.ok},`,
    `  "source": ${quote(value.source)},`,
    `  "mode": ${quote(value.mode)},`,
    `  "ref": ${quote(value.ref)},`,
    `  "commit": ${quote(value.commit)},`,
    `  "adapters": ${quote(value.adapters)},`,
    `  "installed": ${list(value.installed)},`,
    `  "skipped": ${list(value.skipped)},`,
    `  "rejected": ${list(value.rejected)},`,
    `  "errors": ${list(value.errors)}`,
    "}",
    "",
  ].join("\n");
export const writeStatus = (
  settings: Settings,
  status: Status
): Effect.Effect<StatusResult, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* status1() {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const file = statusFile(settings, path);
    const encoded = yield* encodeStatus(status).pipe(
      Effect.orElseSucceed(() => null)
    );
    const written = yield* Effect.gen(function* status2() {
      if (encoded === null) {
        return false;
      }
      yield* fs.makeDirectory(settings.stateDir, { recursive: true });
      yield* fs.writeFileString(file, serialize(encoded));
      return true;
    }).pipe(Effect.orElseSucceed(() => false));
    return {
      file,
      warning: written ? null : `cannot write ${file} — status not written`,
    };
  });
