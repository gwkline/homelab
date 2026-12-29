import { Console, Effect, Option, Schema, SchemaGetter } from "effect";
import { Argument, Command, Flag } from "effect/cli";

import { isMain, print, run } from "./cli.ts";
import type { ExportRoot, RawFileInfo } from "./files.ts";
import {
  checkReadable,
  entryPath,
  exportRoot,
  extension,
  fileInfo,
  fingerprint,
  identity,
  inputPath,
  libraryBundle,
  overlaps,
  placeholder,
  RawFilesLive,
  readDirectory,
} from "./files.ts";

const photos = new Set(
  ".jpg .jpeg .heic .heif .png .webp .dng .tif .tiff .gif .avif .cr2 .cr3 .nef .arw .raf .rw2".split(
    " "
  )
);
const videos = new Set(
  ".mov .mp4 .m4v .avi .mkv .mts .m2ts .3gp .webm .mpg .mpeg".split(" ")
);

const category = (ext: string) => {
  if (photos.has(ext)) {
    return "photos";
  }
  return videos.has(ext) ? "videos" : "other";
};

export const scan = Effect.fnUntraced(function* scan(
  root: ExportRoot,
  verify: boolean,
  sourceFiles?: ReadonlySet<string>
) {
  // oxlint-disable-next-line sort-keys -- Output field order is part of the CLI format.
  const totals = {
    files: 0,
    bytes: 0,
    photos: 0,
    videos: 0,
    other: 0,
    photos_bytes: 0,
    videos_bytes: 0,
    other_bytes: 0,
    placeholders: 0,
    unresolved: 0,
  };
  const hashes = new Map<string, number>();
  const identities = new Set<string>();
  const counts = { shared: 0 };
  const directories: { info: RawFileInfo; path: Buffer }[] = [
    { info: root.info, path: Buffer.from(root.path) },
  ];
  const visit = Effect.fnUntraced(
    function* visit(path: Buffer, name: Buffer) {
      const info = yield* fileInfo(path);
      if (info.isDirectory()) {
        if (libraryBundle(name.toString())) {
          totals.unresolved += 1;
        } else {
          directories.push({ info, path });
        }
        return;
      }
      const ext = extension(name);
      if (yield* placeholder(path, ext)) {
        totals.placeholders += 1;
        totals.unresolved += 1;
        return;
      }
      if (!info.isFile() || info.size === 0n) {
        totals.unresolved += 1;
        return;
      }
      if (verify) {
        const hash = (yield* fingerprint(path, info)).toString("hex");
        hashes.set(hash, (hashes.get(hash) ?? 0) + 1);
        const key = identity(info);
        if (sourceFiles === undefined) {
          identities.add(key);
        } else if (sourceFiles.has(key)) {
          counts.shared += 1;
        }
      } else {
        yield* checkReadable(path, info);
      }
      totals.files += 1;
      const bytes = Number(info.size);
      totals.bytes += bytes;
      const kind = category(ext);
      totals[kind] += 1;
      totals[`${kind}_bytes`] += bytes;
    },
    Effect.orElseSucceed(() => {
      totals.unresolved += 1;
    })
  );
  while (directories.length > 0) {
    const directory = directories.pop();
    if (!directory) {
      break;
    }
    const names = yield* Effect.option(
      readDirectory(directory.path, directory.info)
    );
    if (Option.isNone(names)) {
      totals.unresolved += 1;
      continue;
    }
    for (const name of names.value) {
      const path = entryPath(directory.path, name);
      yield* visit(path, name);
    }
  }
  return { hashes, identities, shared: counts.shared, totals };
});

export const missing = (
  expected: ReadonlyMap<string, number>,
  actual: ReadonlyMap<string, number>
) => {
  let count = 0;
  for (const [hash, amount] of expected) {
    count += Math.max(0, amount - (actual.get(hash) ?? 0));
  }
  return count;
};

const Count = Schema.Trimmed.check(
  Schema.isPattern(/^[+-]?\d(?:_?\d)*$/u)
).pipe(
  Schema.decodeTo(
    Schema.BigInt.check(Schema.isGreaterThanOrEqualToBigInt(0n)),
    {
      decode: SchemaGetter.transform((value) =>
        BigInt(value.replaceAll("_", ""))
      ),
      encode: SchemaGetter.transform(String),
    }
  )
);
const parseCount = Schema.decodeOption(
  Schema.Trim.pipe(Schema.decodeTo(Count))
);

// JSON.rawJSON is available in Node 24 but is not yet in the TS lib.
const encodeInventory = (result: object) =>
  JSON.stringify(
    result,
    (_, value: unknown) =>
      typeof value === "bigint"
        ? Reflect.get(JSON, "rawJSON")(value.toString())
        : value,
    2
  );

const invalid = (message: string) =>
  Effect.andThen(
    Console.error(`inventory: error: ${message}`),
    Effect.sync(() => {
      process.exitCode = 2;
    })
  );

const command = Command.make(
  "inventory",
  {
    annualGb: Flag.String("annual-gb").pipe(
      Flag.withDescription("expected whole family additions")
    ),
    copy: Flag.String("copy").pipe(
      Flag.withDescription("also hash and compare a separate static tree"),
      Flag.optional
    ),
    export: Argument.String("export"),
    unexported: Flag.String("unexported").pipe(
      Flag.withDescription("known source items missing from this export"),
      Flag.optional
    ),
  },
  Effect.fnUntraced(function* command(args) {
    const unexported = Option.match(args.unexported, {
      onNone: () => null,
      onSome: (value) => Option.getOrNull(parseCount(value)),
    });
    if (Option.isSome(args.unexported) && unexported === null) {
      return yield* invalid("missing item count must be a nonnegative integer");
    }
    const annual = parseCount(args.annualGb);
    if (Option.isNone(annual)) {
      return yield* invalid("growth must be a nonnegative integer");
    }
    const roots = yield* Effect.option(
      Effect.all({
        copy: Option.match(args.copy, {
          onNone: () => Effect.succeedNone,
          onSome: (path) => Effect.asSome(exportRoot(inputPath(path))),
        }),
        source: exportRoot(inputPath(args.export)),
      })
    );
    if (Option.isNone(roots)) {
      return yield* invalid(
        "use exported folders, without links or library bundles"
      );
    }
    const { source, copy } = roots.value;
    if (Option.isSome(copy) && overlaps(source, copy.value)) {
      return yield* invalid("use separate, non-overlapping folders");
    }
    const first = yield* scan(source, Option.isSome(copy));
    let failed =
      first.totals.unresolved > 0 ||
      first.totals.files === 0 ||
      (unexported ?? 0n) > 0n;
    const projected =
      (BigInt(first.totals.bytes) + 3n * annual.value * 1_000_000_000n) * 8n;
    const projection = failed
      ? {}
      : { primary_gb_3y: (projected + 4_999_999_999n) / 5_000_000_000n };
    const comparison = yield* Option.match(copy, {
      onNone: () => Effect.succeed({}),
      onSome: (secondRoot) =>
        Effect.map(scan(secondRoot, true, first.identities), (second) => {
          const absent = missing(first.hashes, second.hashes);
          const extra = missing(second.hashes, first.hashes);
          failed ||=
            second.totals.unresolved > 0 ||
            second.shared > 0 ||
            absent > 0 ||
            extra > 0;
          // oxlint-disable-next-line sort-keys -- Output field order is part of the CLI format.
          return {
            copy: second.totals,
            missing: absent,
            extra,
            same_filesystem: source.info.dev === secondRoot.info.dev,
            shared_files: second.shared,
          };
        }),
    });
    const complete = Option.isSome(copy) ? "matched" : "estimate_only";
    // oxlint-disable-next-line sort-keys -- Output field order is part of the CLI format.
    const result = {
      export: first.totals,
      annual_gb: annual.value,
      unexported,
      ...projection,
      ...comparison,
      status: failed ? "review" : complete,
    };
    yield* print(encodeInventory(result), Number(failed));
  })
).pipe(
  Command.withDescription(
    "Offline reconciliation of static export trees. Never emit paths or hashes."
  ),
  Command.provide(RawFilesLive)
);

export const runInventoryCli = () => run(command);

if (isMain(import.meta.url, import.meta.main)) {
  runInventoryCli();
}
