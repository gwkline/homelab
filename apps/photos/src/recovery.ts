import { createHash } from "node:crypto";
import Path from "node:path";
import { isDeepStrictEqual } from "node:util";

import { Effect, FileSystem, Schema } from "effect";
import { Argument, Command } from "effect/cli";

import { isMain, print, printStatus, run } from "./cli.ts";
import type { RawFileInfo, RawFileOperations } from "./files.ts";
import {
  entryPath,
  existingPath,
  extension,
  fileInfo,
  fingerprint,
  inputPath,
  isWithin,
  outputPath,
  placeholder,
  RawFilesLive,
  readDirectory,
  readReference,
  Unreadable,
} from "./files.ts";

const tree = Effect.fnUntraced(function* tree(
  root: string,
  before: RawFileInfo
) {
  const digest = createHash("sha256");
  let files = 0;
  let bytes = 0n;
  const visit = (
    folder: Buffer,
    info: RawFileInfo,
    prefix: Buffer
  ): Effect.Effect<
    void,
    Effect.Error<ReturnType<typeof placeholder>>,
    RawFileOperations | Effect.Services<ReturnType<typeof placeholder>>
  > =>
    Effect.gen(function* visitDirectory() {
      const names = yield* readDirectory(folder, info);
      for (const name of names.toSorted(Buffer.compare)) {
        const path = entryPath(folder, name);
        const child = yield* fileInfo(path);
        if (yield* placeholder(path, extension(name))) {
          return yield* new Unreadable({});
        }
        const relative = Buffer.concat([prefix, name]);
        if (child.isDirectory()) {
          digest.update("D").update(relative).update("\0");
          yield* visit(
            path,
            child,
            Buffer.concat([relative, Buffer.from("/")])
          );
        } else if (child.isFile()) {
          const hash = yield* fingerprint(path, child);
          digest.update("F").update(relative).update("\0").update(hash);
          files += 1;
          bytes += child.size;
        } else {
          return yield* new Unreadable({});
        }
      }
    });
  yield* visit(Buffer.from(root), before, Buffer.alloc(0));
  if (bytes === 0n) {
    return yield* new Unreadable({});
  }
  return { bytes: Number(bytes), files, sha256: digest.digest("hex") };
});

const measure = Effect.fnUntraced(function* measure(root: string) {
  const sections = yield* readDirectory(root, yield* fileInfo(root));
  if (
    sections
      .map((name) => name.toString())
      .toSorted()
      .join("\0") !== "config\0database.dump\0media"
  ) {
    return yield* new Unreadable({});
  }
  const media = Path.join(root, "media");
  const config = Path.join(root, "config");
  const mediaInfo = yield* fileInfo(media);
  const configInfo = yield* fileInfo(config);
  const dump = Path.join(root, "database.dump");
  const info = yield* fileInfo(dump);
  if (
    !mediaInfo.isDirectory() ||
    !configInfo.isDirectory() ||
    !info.isFile() ||
    info.size === 0n
  ) {
    return yield* new Unreadable({});
  }
  const database = (yield* fingerprint(dump, info)).toString("hex");
  return {
    config: yield* tree(config, configInfo),
    database,
    format: 1,
    media: yield* tree(media, mediaInfo),
  };
});

const decodeReference = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      config: Schema.optional(Schema.Unknown),
      database: Schema.optional(Schema.Unknown),
      format: Schema.Literal(1),
      media: Schema.optional(Schema.Unknown),
    })
  )
);

const command = Command.make(
  "recovery",
  {
    positional: [
      Argument.Literals("action", ["record", "verify"]),
      Argument.String("root"),
      Argument.String("reference"),
    ],
  },
  Effect.fnUntraced(
    function* handleRecovery({ positional: [action, rootArg, referenceArg] }) {
      const supplied = inputPath(rootArg);
      if (!(yield* fileInfo(supplied)).isDirectory()) {
        return yield* new Unreadable({});
      }
      const root = yield* existingPath(supplied);
      const reference = inputPath(referenceArg);
      if (isWithin(yield* outputPath(reference), root)) {
        return yield* new Unreadable({});
      }
      if (action === "record") {
        const data = yield* measure(root);
        const fs = yield* FileSystem.FileSystem;
        const encoded = yield* Schema.encodeEffect(
          Schema.fromJsonString(Schema.Unknown)
        )(data);
        yield* fs.writeFileString(reference, encoded, {
          flag: "wx",
          mode: 0o600,
        });
        return yield* printStatus("recorded", 0);
      }
      const info = yield* fileInfo(reference);
      if (!info.isFile()) {
        return yield* new Unreadable({});
      }
      const expected = yield* decodeReference(
        yield* readReference(reference, info)
      );
      const actual = yield* measure(root);
      const sections = ["media", "database", "config"] as const;
      const changed = sections.filter(
        (key) => !isDeepStrictEqual(actual[key], expected[key])
      );
      const status = changed.length > 0 ? "mismatch" : "files_verified";
      yield* print(
        `{"status": "${status}", "changed": [${changed.map((key) => `"${key}"`).join(", ")}]}`,
        Number(changed.length > 0)
      );
    },
    Effect.matchEffect({
      onFailure: () => printStatus("unverified", 1),
      onSuccess: () => Effect.void,
    })
  )
).pipe(
  Command.withDescription(
    "Record or verify a static Photos recovery set without the original server."
  ),
  Command.provide(RawFilesLive)
);

if (isMain(import.meta.url, import.meta.main)) {
  run(command);
}
