import { homedir } from "node:os";
import nodePath from "node:path";

import { Config, Data, Effect, FileSystem } from "effect";

export const corpusRoot = Config.String("GAVIN_VOICE_LOCAL").pipe(
  Config.withDefault(nodePath.join(homedir(), "git-dev", "gavin-voice-local"))
);

// Python's str.isspace includes the four information separators, but not BOM.
export const pythonSpace = String.raw`[\p{White_Space}\u001C-\u001F]`;
const leadingSpace = new RegExp(`^${pythonSpace}+`, "u");
const trailingSpace = new RegExp(`${pythonSpace}+$`, "u");
const spaceRun = new RegExp(`${pythonSpace}+`, "gu");

export const stripStart = (text: string) => text.replace(leadingSpace, "");
export const strip = (text: string) =>
  stripStart(text).replace(trailingSpace, "");
export const normalize = (text: string) =>
  strip(text).replaceAll(spaceRun, " ");

class InvalidUtf8 extends Data.TaggedError("InvalidUtf8")<{
  message: string;
}> {}

export const decodeText = (bytes: Uint8Array) =>
  Effect.try({
    catch: () => new InvalidUtf8({ message: "Invalid UTF-8 in corpus input" }),
    try: () =>
      new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
        .decode(bytes)
        .replaceAll(/\r\n?/gu, "\n"),
  });

export const readText = Effect.fnUntraced(function* readText(path: string) {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.readFile(path).pipe(Effect.flatMap(decodeText));
});
