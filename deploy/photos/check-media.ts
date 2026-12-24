// The marker stays outside the server's writable library. A blank volume
// must never bootstrap itself into a substitute for missing originals.
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import {
  ByteSize,
  Config,
  Console,
  Data,
  Effect,
  FileSystem,
  Option,
} from "effect";

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;

class Unverified extends Data.TaggedError("Unverified") {}

const verify = Effect.fnUntraced(function* verify(root: string | undefined) {
  const fs = yield* FileSystem.FileSystem;
  const expected = yield* Config.String("PHOTOS_VOLUME_ID");
  if (!root || !uuid.test(expected)) {
    return yield* new Unverified();
  }
  const volume = yield* fs.lstat(root);
  const library = yield* fs.lstat(`${root}/library`);
  const markerPath = `${root}/.photos-volume`;
  const marker = yield* fs.lstat(markerPath);
  if (
    volume.type !== "Directory" ||
    library.type !== "Directory" ||
    library.dev !== volume.dev ||
    marker.type !== "File" ||
    marker.dev !== volume.dev ||
    Option.getOrUndefined(marker.nlink) !== 1n ||
    ByteSize.toNumberUnsafe(marker.size) !== expected.length + 1 ||
    (yield* fs.readFileString(markerPath)) !== `${expected}\n`
  ) {
    return yield* new Unverified();
  }
});

verify(process.argv[2]).pipe(
  Effect.provide(NodeFileSystem.layer),
  // Even filesystem errors can include private paths.
  Effect.catchCause(() =>
    Console.error(
      "Photos media verification failed. Check the storage mount."
    ).pipe(
      Effect.andThen(
        Effect.sync(() => {
          process.exitCode = 1;
        })
      )
    )
  ),
  NodeRuntime.runMain
);
