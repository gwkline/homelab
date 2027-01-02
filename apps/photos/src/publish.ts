import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import {
  lstat,
  open,
  readdir,
  realpath,
  rename,
  stat,
  unlink,
} from "node:fs/promises";
import path from "node:path";

import { Clock, Console, Context, Effect, Layer, Schema } from "effect";
import { Argument, Command, Flag } from "effect/cli";

import { isMain } from "./cli.ts";
import { HistoryLedgerLive, readHistory } from "./history.ts";
import {
  reportOutcome,
  ReportUnavailable,
  reportUsageError,
  runReportCommand,
} from "./report-command.ts";

type Kind = "disk" | "recovery";
type ReportName = `${Kind}.json`;
const diskLimit = 1024;

export class ReportFiles extends Context.Service<
  ReportFiles,
  {
    readonly readDisk: (
      source: string
    ) => Effect.Effect<Uint8Array, ReportUnavailable>;
    readonly exportGroup: (
      source: string,
      directory: string
    ) => Effect.Effect<number, ReportUnavailable>;
    readonly replace: (
      directory: string,
      name: ReportName,
      group: number,
      encoded: string
    ) => Effect.Effect<void, ReportUnavailable>;
  }
>()("homelab/photos/ReportFiles") {}

const io = <A>(run: () => Promise<A>) =>
  Effect.tryPromise({ catch: () => new ReportUnavailable(), try: run });

const readBounded = Effect.fnUntraced(function* readBounded(
  file: FileHandle,
  limit: number
) {
  const data = Buffer.alloc(limit + 1);
  let offset = 0;
  while (offset < data.length) {
    const start = offset;
    const { bytesRead } = yield* io(() =>
      file.read(data, start, data.length - start)
    );
    if (bytesRead === 0) {
      return data.subarray(0, offset);
    }
    offset += bytesRead;
  }
  return yield* new ReportUnavailable();
});

const rawJson = (JSON as JSON & { rawJSON: (value: string) => unknown })
  .rawJSON;
const Media = Schema.Struct({
  available_bytes: Schema.BigInt,
  capacity_bytes: Schema.BigInt,
});
const Disk = Schema.Struct({
  findings: Schema.Array(
    Schema.Literals(["ready", "pressure", "root", "unverified"])
  ),
  format: Schema.Literal(1n),
  media: Schema.optionalKey(Schema.NullOr(Media)),
  observed_at: Schema.BigInt,
});
const decodePayload = Schema.decodeUnknownEffect(Disk);

const validDisk = (
  { observed_at: observed, findings, media }: typeof Disk.Type,
  now: number
) => {
  if (
    observed <= 0n ||
    observed > now ||
    findings.length === 0 ||
    new Set(findings).size !== findings.length ||
    (findings.includes("ready") && findings.length !== 1)
  ) {
    return false;
  }
  if (media === null || media === undefined) {
    return findings.includes("unverified") && !findings.includes("pressure");
  }
  const { available_bytes: free, capacity_bytes: total } = media;
  return (
    free >= 0n &&
    total > 0n &&
    free <= total &&
    free * 4n < total === findings.includes("pressure")
  );
};

const encodeDisk = ({
  observed_at: observed,
  findings,
  media,
}: typeof Disk.Type) =>
  JSON.stringify(
    {
      findings,
      format: 1,
      media:
        media === null || media === undefined
          ? null
          : {
              available_bytes: rawJson(String(media.available_bytes)),
              capacity_bytes: rawJson(String(media.capacity_bytes)),
            },
      observed_at: Number(observed),
    },
    [
      "format",
      "observed_at",
      "findings",
      "media",
      "available_bytes",
      "capacity_bytes",
    ]
  );

const parseDisk = (raw: Uint8Array): unknown =>
  JSON.parse(
    new TextDecoder("utf-8", { fatal: true }).decode(raw),
    (_key, value: unknown, context?: { source?: string }) =>
      typeof value === "number" &&
      context?.source !== undefined &&
      /^-?\d+$/u.test(context.source)
        ? BigInt(context.source)
        : value
  );

const decodeDisk = Effect.fnUntraced(function* decodeDisk(
  raw: Uint8Array,
  now: number
) {
  const payload = yield* Effect.try({
    catch: () => new ReportUnavailable(),
    try: () => parseDisk(raw),
  });
  const disk = yield* decodePayload(payload).pipe(
    Effect.mapError(() => new ReportUnavailable())
  );
  if (!validDisk(disk, now)) {
    return yield* new ReportUnavailable();
  }
  return encodeDisk(disk);
});

const diskReadFlags =
  // oxlint-disable-next-line eslint/no-bitwise -- Node open flags are bitmasks.
  constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
const readDisk = (source: string) =>
  Effect.acquireUseRelease(
    io(() => open(source, diskReadFlags)),
    Effect.fnUntraced(function* inspectDisk(file: FileHandle) {
      const info = yield* io(() => file.stat());
      if (
        !info.isFile() ||
        info.uid !== process.getuid?.() ||
        info.mode % 0o100 !== 0
      ) {
        return yield* new ReportUnavailable();
      }
      return yield* readBounded(file, diskLimit);
    }),
    (file) => io(() => file.close()).pipe(Effect.ignore)
  );

const removeDotSegments = (directory: string) =>
  `/${directory
    .split("/")
    .filter((segment) => segment !== "" && segment !== ".")
    .join("/")}`;

const exportGroup = Effect.fnUntraced(function* inspectExport(
  source: string,
  directory: string
) {
  if (
    !path.isAbsolute(directory) ||
    (yield* io(() => realpath(directory))) !== removeDotSegments(directory)
  ) {
    return yield* new ReportUnavailable();
  }
  const info = yield* io(() => stat(directory));
  // oxlint-disable-next-line eslint/no-bitwise -- Mode bits enforce the export's permissions.
  const unsafeMode = (info.mode & 0o027) !== 0;
  if (!info.isDirectory() || info.uid !== process.getuid?.() || unsafeMode) {
    return yield* new ReportUnavailable();
  }
  const fromExport = path.relative(
    directory,
    yield* io(() => realpath(source))
  );
  const sourceInfo = yield* io(() => lstat(source));
  if (
    (!path.isAbsolute(fromExport) &&
      fromExport !== ".." &&
      !fromExport.startsWith("../")) ||
    sourceInfo.isSymbolicLink()
  ) {
    return yield* new ReportUnavailable();
  }
  return info.gid;
});

const stagingPath = (directory: string) =>
  path.join(directory, `.photos-${randomUUID()}`);

const atomicReport = (
  directory: string,
  name: string,
  group: number,
  encoded: string
) =>
  Effect.gen(function* writeReportAtomically() {
    const temporary = stagingPath(directory);
    yield* Effect.acquireUseRelease(
      io(() => open(temporary, "wx", 0o600)),
      Effect.fnUntraced(function* writeAndReplace(file: FileHandle) {
        yield* io(() => file.writeFile(encoded));
        const info = yield* io(() => file.stat());
        if (info.gid !== group) {
          return yield* new ReportUnavailable();
        }
        yield* io(() => file.chmod(0o640));
        yield* io(() => file.sync());
        yield* io(() => file.close());
        yield* io(() => rename(temporary, path.join(directory, name)));
      }),
      (file) =>
        Effect.andThen(
          io(() => file.close()).pipe(Effect.ignore),
          io(() => unlink(temporary)).pipe(Effect.ignore)
        )
    );
  });

export const ReportFilesLive = Layer.succeed(ReportFiles, {
  exportGroup,
  readDisk,
  replace: Effect.fnUntraced(
    function* replace(directory, name, group, encoded) {
      const entries = yield* io(() =>
        readdir(directory, { withFileTypes: true })
      );
      if (entries.some((entry) => entry.name !== name || !entry.isFile())) {
        return yield* new ReportUnavailable();
      }
      yield* atomicReport(directory, name, group, encoded);
    }
  ),
});

export const publishReport = Effect.fnUntraced(function* publishOneReport(
  kind: Kind,
  source: string,
  directory: string,
  now: number
) {
  const files = yield* ReportFiles;
  const group = yield* files.exportGroup(source, directory);
  const encoded = yield* kind === "disk"
    ? files.readDisk(source).pipe(Effect.flatMap((raw) => decodeDisk(raw, now)))
    : readHistory(source, now).pipe(
        Effect.map((report) => JSON.stringify(report))
      );
  if (Buffer.byteLength(encoded) > (kind === "disk" ? diskLimit : 8192)) {
    return yield* new ReportUnavailable();
  }
  yield* files.replace(directory, `${kind}.json`, group, encoded);
});

const usage = "publish.ts {disk,recovery} SOURCE DIRECTORY";
const command = Command.make(
  "publish",
  {
    help: Flag.Boolean("help").pipe(
      Flag.withAlias("h"),
      Flag.withoutNegation,
      Flag.withOptionalValue("true"),
      Flag.atLeast(0),
      Flag.map((values) => values.length > 0)
    ),
    positionals: Argument.String("arguments").pipe(Argument.variadic()),
  },
  ({ help, positionals }) => {
    if (help) {
      return Console.log(`usage: ${usage}`);
    }
    const [kind, source, target] = positionals;
    if (
      positionals.length !== 3 ||
      (kind !== "disk" && kind !== "recovery") ||
      source === undefined ||
      target === undefined
    ) {
      return reportUsageError(usage);
    }
    return reportOutcome(
      Clock.currentTimeMillis.pipe(
        Effect.flatMap((time) =>
          publishReport(kind, source, target, Math.floor(time / 1000))
        )
      ),
      Console.error("Photos report unavailable")
    );
  }
).pipe(Command.provide(Layer.mergeAll(HistoryLedgerLive, ReportFilesLive)));

const prepareArgs = (args: readonly string[]) => {
  for (const arg of args) {
    if (arg === "--") {
      break;
    }
    if (arg === "--h" || /^(?:--h(?:elp)?=|-h+=|--=|-(?:\d|\.\d))/u.test(arg)) {
      return ["--invalid-arguments"];
    }
  }
  return args;
};

if (isMain(import.meta.url)) {
  runReportCommand(command, usage, { builtInHelp: false, prepareArgs });
}
