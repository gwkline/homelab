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
import { parseArgs } from "node:util";

import { Clock, Console, Effect } from "effect";

import { readHistory } from "./history.ts";
import {
  isReportMain,
  ReportUnavailable,
  runReportCommand,
} from "./report-command.ts";

type Kind = "disk" | "recovery";
const allowedFindings = new Set(["ready", "pressure", "root", "unverified"]);
const diskLimit = 1024;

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
  return yield* Effect.fail(new ReportUnavailable());
});

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const rawJson = (JSON as JSON & { rawJSON: (value: string) => unknown })
  .rawJSON;
const encodeDisk = (observed: bigint, findings: unknown[], media: unknown) =>
  JSON.stringify(
    { findings, format: 1, media, observed_at: Number(observed) },
    [
      "format",
      "observed_at",
      "findings",
      "media",
      "available_bytes",
      "capacity_bytes",
    ]
  );

const decodeMedia = (media: unknown, findings: unknown[]) => {
  if (media === null || media === undefined) {
    if (!findings.includes("unverified") || findings.includes("pressure")) {
      throw new ReportUnavailable();
    }
    return null;
  }
  if (!isObject(media)) {
    throw new ReportUnavailable();
  }
  const { available_bytes: free, capacity_bytes: total } = media;
  if (
    typeof free !== "bigint" ||
    typeof total !== "bigint" ||
    free < 0n ||
    total <= 0n ||
    free > total ||
    free * 4n < total !== findings.includes("pressure")
  ) {
    throw new ReportUnavailable();
  }
  return {
    available_bytes: rawJson(String(free)),
    capacity_bytes: rawJson(String(total)),
  };
};

const decodeDisk = (raw: Buffer, now: number) => {
  const data: unknown = JSON.parse(
    new TextDecoder("utf-8", { fatal: true }).decode(raw),
    (_key, value: unknown, context?: { source?: string }) =>
      typeof value === "number" &&
      context?.source !== undefined &&
      /^-?\d+$/u.test(context.source)
        ? BigInt(context.source)
        : value
  );
  if (!isObject(data) || data.format !== 1n) {
    throw new ReportUnavailable();
  }
  const { observed_at: observed, findings, media } = data;
  if (
    typeof observed !== "bigint" ||
    observed <= 0n ||
    observed > now ||
    !Array.isArray(findings) ||
    findings.length === 0 ||
    findings.some(
      (item: unknown) => typeof item !== "string" || !allowedFindings.has(item)
    ) ||
    new Set(findings).size !== findings.length ||
    (findings.includes("ready") && findings.length !== 1)
  ) {
    throw new ReportUnavailable();
  }
  return encodeDisk(observed, findings, decodeMedia(media, findings));
};

const diskReadFlags =
  // oxlint-disable-next-line eslint/no-bitwise -- Node open flags are bitmasks.
  constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
const diskReport = (source: string, now: number) =>
  Effect.acquireUseRelease(
    io(() => open(source, diskReadFlags)),
    Effect.fnUntraced(function* inspectDisk(file: FileHandle) {
      const info = yield* io(() => file.stat());
      if (
        !info.isFile() ||
        info.uid !== process.getuid?.() ||
        info.mode % 0o100 !== 0
      ) {
        return yield* Effect.fail(new ReportUnavailable());
      }
      const data = yield* readBounded(file, diskLimit);
      return yield* Effect.try({
        catch: () => new ReportUnavailable(),
        try: () => decodeDisk(data, now),
      });
    }),
    (file) => io(() => file.close()).pipe(Effect.ignore)
  );

const removeDotSegments = (directory: string) =>
  `/${directory
    .split("/")
    .filter((segment) => segment !== "" && segment !== ".")
    .join("/")}`;

const exportInfo = Effect.fnUntraced(function* inspectExport(
  source: string,
  directory: string
) {
  if (
    !path.isAbsolute(directory) ||
    (yield* io(() => realpath(directory))) !== removeDotSegments(directory)
  ) {
    return yield* Effect.fail(new ReportUnavailable());
  }
  const info = yield* io(() => stat(directory));
  // oxlint-disable-next-line eslint/no-bitwise -- Mode bits enforce the export's permissions.
  const unsafeMode = (info.mode & 0o027) !== 0;
  if (!info.isDirectory() || info.uid !== process.getuid?.() || unsafeMode) {
    return yield* Effect.fail(new ReportUnavailable());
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
    return yield* Effect.fail(new ReportUnavailable());
  }
  return info;
});

const encodeReport = (report: unknown) => JSON.stringify(report);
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
          return yield* Effect.fail(new ReportUnavailable());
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

export const publishReport = (
  kind: Kind,
  source: string,
  directory: string,
  now: number
) =>
  Effect.gen(function* publishOneReport() {
    const info = yield* exportInfo(source, directory);
    const encoded = yield* kind === "disk"
      ? diskReport(source, now)
      : readHistory(source, now).pipe(Effect.map(encodeReport));
    const name = `${kind}.json`;
    const entries = yield* io(() =>
      readdir(directory, { withFileTypes: true })
    );
    if (
      entries.some((entry) => entry.name !== name || !entry.isFile()) ||
      Buffer.byteLength(encoded) > (kind === "disk" ? diskLimit : 8192)
    ) {
      return yield* Effect.fail(new ReportUnavailable());
    }
    yield* atomicReport(directory, name, info.gid, encoded);
  });

const usage = "publish.ts {disk,recovery} SOURCE DIRECTORY";
const parse = (
  argv: string[]
): { directory: string; kind: Kind; source: string } | undefined => {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    args: argv,
    options: { help: { short: "h", type: "boolean" } },
  });
  if (values.help) {
    return;
  }
  const [kind, source, directory] = positionals;
  if (
    positionals.length !== 3 ||
    (kind !== "disk" && kind !== "recovery") ||
    source === undefined ||
    directory === undefined
  ) {
    throw new Error("Expected report kind, source and export directory");
  }
  return { directory, kind, source };
};

if (isReportMain(import.meta.url)) {
  process.exitCode = await runReportCommand(
    parse,
    ({ kind, source, directory }) =>
      Clock.currentTimeMillis.pipe(
        Effect.flatMap((time) =>
          publishReport(kind, source, directory, Math.floor(time / 1000))
        )
      ),
    usage,
    Console.error("Photos report unavailable")
  );
}
