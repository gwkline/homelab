import { realpathSync } from "node:fs";

import { Config, Data, Effect, FileSystem, Schema } from "effect";

export const corpusRoot = Config.String("GAVIN_REVIEW_LOCAL").pipe(
  Config.withDefault("/Users/gkline/git-dev/gavin-review-local")
);

export const pythonSpace = String.raw`[\p{White_Space}\u001C-\u001F]`;
const leadingSpace = new RegExp(`^${pythonSpace}+`, "u");
const trailingSpace = new RegExp(`${pythonSpace}+$`, "u");
const spaceRun = new RegExp(`${pythonSpace}+`, "gu");
// oxlint-disable-next-line no-control-regex
const jsonLines = /[\n\u000B\u000C\u001C-\u001E\u0085\u2028\u2029]/u;

export const stripStart = (text: string) => text.replace(leadingSpace, "");
export const strip = (text: string) =>
  stripStart(text).replace(trailingSpace, "");
export const normalize = (text: string) =>
  strip(text).replaceAll(spaceRun, " ");

export const truncateChars = (text: string, maxChars: number) => {
  const chars = [...text];
  if (chars.length <= maxChars) {
    return text;
  }
  return `${chars.slice(0, Math.max(0, maxChars - 1)).join("")}…`;
};

export class CorpusIoError extends Data.TaggedError("CorpusIoError")<{
  message: string;
}> {}

export const decodeText = (bytes: Uint8Array) =>
  Effect.try({
    catch: () =>
      new CorpusIoError({ message: "Invalid UTF-8 in corpus input" }),
    try: () =>
      new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
        .decode(bytes)
        .replaceAll(/\r\n?/gu, "\n"),
  });

export const readText = Effect.fnUntraced(function* readText(path: string) {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.readFile(path).pipe(Effect.flatMap(decodeText));
});

export const parseJsonl = <S extends Schema.Constraint>(
  schema: S,
  raw: string,
  path: string
) => {
  const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(schema));
  return Effect.forEach(raw.split(jsonLines), (line, index) =>
    strip(line)
      ? decode(line).pipe(
          Effect.map((row) => [row]),
          Effect.mapError(
            () =>
              new CorpusIoError({
                message: `Invalid JSONL in ${path} at line ${index + 1}`,
              })
          )
        )
      : Effect.succeed([])
  ).pipe(Effect.map((rows) => rows.flat()));
};

export const readOptionalJsonl = <S extends Schema.Constraint>(
  schema: S,
  path: string
) =>
  Effect.gen(function* readOptional() {
    const fs = yield* FileSystem.FileSystem;
    if (!(yield* fs.exists(path))) {
      return [];
    }
    const raw = yield* readText(path);
    return yield* parseJsonl(schema, raw, path);
  });

export const formatJsonl = (rows: readonly object[]) =>
  rows.length === 0
    ? ""
    : `${rows.map((row) => JSON.stringify(row)).join("\n")}\n`;

export const formatJsonPretty = (value: object) =>
  `${JSON.stringify(value, null, 2)}\n`;

export const isEntrypoint = (
  entry: string | undefined,
  moduleFilename: string
) => {
  if (!entry) {
    return false;
  }
  try {
    return realpathSync(entry) === moduleFilename;
  } catch {
    return false;
  }
};
