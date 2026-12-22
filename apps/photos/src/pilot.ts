import { createHash } from "node:crypto";
import Path from "node:path";
import { crc32 } from "node:zlib";

import { Effect, FileSystem } from "effect";
import { Argument, Command } from "effect/cli";

import { isMain, printStatus, run } from "./cli.ts";
import {
  containsLibrary,
  exportRoot,
  inputPath,
  outputPath,
  overlaps,
  Unreadable,
} from "./files.ts";
import { missing, scan } from "./inventory.ts";

const accounts = ["A", "B"] as const;
const kinds = ["private", "shared"] as const;
const width = 480;
const height = 320;
const rowBytes = 1 + 3 * width;

const uint32 = (value: number) => {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32BE(value);
  return bytes;
};

const chunk = (tag: string, payload: Buffer) => {
  const data = Buffer.concat([Buffer.from(tag, "ascii"), payload]);
  return Buffer.concat([uint32(payload.length), data, uint32(crc32(data))]);
};

const adler32 = (bytes: Buffer) => {
  let a = 1;
  let b = 0;
  for (const byte of bytes) {
    a = (a + byte) % 65_521;
    b = (b + a) % 65_521;
  }
  return b * 65_536 + a;
};

const storedPixels = (pixels: Buffer) => {
  // Preserve the Python pilot's level-0 zlib block boundaries so existing
  // album downloads still match by original bytes across Node zlib versions.
  const blockSizes = [65_531, 32_772, 65_535, 65_535, 65_535, 65_508, 65_531];
  const stream: Buffer[] = [Buffer.from([0x78, 0x01])];
  let offset = 0;
  for (const size of [
    ...blockSizes,
    pixels.length - blockSizes.reduce((a, b) => a + b, 0),
  ]) {
    const header = Buffer.alloc(5);
    header[0] = Number(offset + size === pixels.length);
    header.writeUInt16LE(size, 1);
    header.writeUInt16LE(0xff_ff - size, 3);
    stream.push(header, pixels.subarray(offset, offset + size));
    offset += size;
  }
  stream.push(uint32(adler32(pixels)));
  return Buffer.concat(stream);
};

const card = (
  account: (typeof accounts)[number],
  kind: (typeof kinds)[number]
) => {
  const background = Buffer.from(
    kind === "private" ? "172033" : "fff3db",
    "hex"
  );
  const accent = Buffer.from(account === "A" ? "009d88" : "e25b33", "hex");
  const centers = account === "A" ? [160] : [118, 202];
  const pixels = Buffer.alloc(height * rowBytes);
  for (let y = 0; y < height; y += 1) {
    const offset = y * rowBytes;
    pixels[offset] = 0;
    pixels.fill(background, offset + 1, offset + rowBytes);
    if (centers.some((center) => Math.abs(y - center) < 26)) {
      pixels.fill(accent, offset + 1 + 80 * 3, offset + 1 + 400 * 3);
    }
  }
  const header = Buffer.concat([
    uint32(width),
    uint32(height),
    Buffer.from([8, 2, 0, 0, 0]),
  ]);
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", header),
    chunk("IDAT", storedPixels(pixels)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
};

const create = Effect.fnUntraced(function* create(folder: string) {
  if (containsLibrary(yield* outputPath(folder))) {
    return yield* new Unreadable({});
  }
  const fs = yield* FileSystem.FileSystem;
  yield* fs.makeDirectory(folder, { mode: 0o700 });
  for (const account of accounts) {
    const path = Path.join(folder, account);
    yield* fs.makeDirectory(path, { mode: 0o700 });
    for (const kind of kinds) {
      yield* fs.writeFile(Path.join(path, `${kind}.png`), card(account, kind), {
        flag: "wx",
      });
    }
  }
  return "created";
});

const checkAlbum = Effect.fnUntraced(function* checkAlbum(
  a: string,
  b: string
) {
  const first = yield* exportRoot(a);
  const second = yield* exportRoot(b);
  if (overlaps(first, second)) {
    return yield* new Unreadable({});
  }
  const hash = (
    account: (typeof accounts)[number],
    kind: (typeof kinds)[number]
  ) => createHash("sha256").update(card(account, kind)).digest("hex");
  const expected = new Map(
    accounts.map((account) => [hash(account, "shared"), 1])
  );
  const privateHashes = accounts.map((account) => hash(account, "private"));
  const source = yield* scan(first, true);
  const copy = yield* scan(second, true, source.identities);
  if (
    privateHashes.some((key) => source.hashes.has(key) || copy.hashes.has(key))
  ) {
    return "private_fixture_found";
  }
  const failed = [source, copy].some(
    ({ totals, hashes, shared }) =>
      totals.unresolved > 0 ||
      shared > 0 ||
      missing(expected, hashes) > 0 ||
      missing(hashes, expected) > 0
  );
  return failed ? "review" : "album_matched";
});

const showResult = <E, R>(program: Effect.Effect<string, E, R>) =>
  program.pipe(
    Effect.orElseSucceed(() => "review"),
    Effect.flatMap((status) =>
      printStatus(
        status,
        Number(status !== "created" && status !== "album_matched")
      )
    )
  );

const command = Command.make("pilot").pipe(
  Command.withDescription(
    "Generate disposable Photos fixtures and compare two independent album downloads."
  ),
  Command.withSubcommands([
    Command.make(
      "create",
      { folder: Argument.String("new_folder") },
      ({ folder }) => showResult(create(inputPath(folder)))
    ),
    Command.make(
      "check-album",
      {
        first: Argument.String("first_download"),
        second: Argument.String("second_download"),
      },
      ({ first, second }) =>
        showResult(checkAlbum(inputPath(first), inputPath(second)))
    ),
  ])
);

if (isMain(import.meta.url, import.meta.main)) {
  run(command);
}
