import { closeSync, lstatSync, openSync, realpathSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

import {
  Clock,
  Console,
  Context,
  Effect,
  Layer,
  Option,
  Schema,
  SchemaGetter,
} from "effect";
import { Argument, Command, Flag } from "effect/cli";

import { isMain } from "./cli.ts";
import {
  reportOutcome,
  ReportUnavailable,
  reportUsageError,
  runReportCommand,
} from "./report-command.ts";

const schema = `
CREATE TABLE attempts (
    destination TEXT NOT NULL,
    kind TEXT NOT NULL,
    finished INTEGER NOT NULL,
    point INTEGER,
    started INTEGER,
    passed INTEGER NOT NULL,
    PRIMARY KEY (destination, kind, finished)
)
`;

const destinations = ["local", "offsite"] as const;
type Destination = (typeof destinations)[number];
type Kind = "backup" | "drill";
interface Attempt {
  readonly destination: Destination;
  readonly kind: Kind;
  readonly finished: bigint;
  readonly point: bigint | null;
  readonly passed: boolean;
  readonly started: bigint | null;
  readonly confirmed: boolean;
}

interface HistoryEvent {
  readonly finished: number;
  readonly passed: boolean;
  readonly point: number | null;
  readonly seconds?: number;
}

type HistoryRows = Readonly<
  Record<Destination, Readonly<Record<Kind, readonly unknown[]>>>
>;

export class HistoryLedger extends Context.Service<
  HistoryLedger,
  {
    readonly initialize: (
      path: string
    ) => Effect.Effect<void, ReportUnavailable>;
    readonly append: (
      path: string,
      attempt: Attempt
    ) => Effect.Effect<void, ReportUnavailable>;
    readonly read: (
      path: string
    ) => Effect.Effect<HistoryRows, ReportUnavailable>;
  }
>()("homelab/photos/HistoryLedger") {}

const sqlite = <A>(run: () => A) =>
  Effect.try({ catch: () => new ReportUnavailable(), try: run });

const openLedger = Effect.fnUntraced(function* openLedger(
  path: string,
  mode: "init" | "ro" | "rw"
) {
  if (mode === "init") {
    yield* sqlite(() => closeSync(openSync(path, "wx", 0o600)));
  }
  const info = yield* sqlite(() => lstatSync(path));
  if (
    !info.isFile() ||
    info.mode % 0o100 !== 0 ||
    info.uid !== process.getuid?.()
  ) {
    return yield* new ReportUnavailable();
  }
  return yield* sqlite(() => {
    const url = pathToFileURL(realpathSync(path));
    url.searchParams.set("mode", mode === "ro" ? "ro" : "rw");
    return new DatabaseSync(url, {
      readOnly: mode === "ro",
      timeout: 5000,
    });
  });
});

const useLedger = <A>(
  path: string,
  mode: "init" | "ro" | "rw",
  use: (db: DatabaseSync) => A
) =>
  Effect.acquireUseRelease(
    openLedger(path, mode),
    (db) => sqlite(() => use(db)),
    (db) => sqlite(() => db.close()).pipe(Effect.ignore)
  );

const readRows = (db: DatabaseSync, destination: Destination, kind: Kind) => {
  const statement = db.prepare(`
    SELECT finished, point, started, passed FROM attempts
    WHERE destination = ? AND kind = ? AND
        (finished IN (SELECT finished FROM attempts WHERE destination = ?
                      AND kind = ? ORDER BY finished DESC LIMIT 7)
         OR finished = (SELECT MAX(finished) FROM attempts
                        WHERE destination = ? AND kind = ? AND passed = 1))
    ORDER BY finished DESC
  `);
  statement.setReadBigInts(true);
  return statement.all(destination, kind, destination, kind, destination, kind);
};

export const HistoryLedgerLive = Layer.succeed(HistoryLedger, {
  append: (path, { destination, kind, finished, point, started, passed }) =>
    useLedger(path, "rw", (db) => {
      db.prepare("INSERT INTO attempts VALUES (?, ?, ?, ?, ?, ?)").run(
        destination,
        kind,
        finished,
        point,
        started,
        Number(passed)
      );
    }),
  initialize: (path) => useLedger(path, "init", (db) => db.exec(schema)),
  read: (path) =>
    useLedger(path, "ro", (db) => {
      db.exec("BEGIN");
      const readDestination = (destination: Destination) => ({
        backup: readRows(db, destination, "backup"),
        drill: readRows(db, destination, "drill"),
      });
      return {
        local: readDestination("local"),
        offsite: readDestination("offsite"),
      };
    }),
});

const validAttempt = (
  { kind, finished, point, passed, started, confirmed }: Attempt,
  now: number
) =>
  finished > 0n &&
  finished <= now &&
  (point === null ? !passed : point > 0n && point <= finished) &&
  (kind === "backup" ||
    (started !== null &&
      started > 0n &&
      started < finished &&
      (point === null || point <= started) &&
      (!passed || confirmed)));

export const recordHistory = Effect.fnUntraced(function* recordHistory(
  path: string,
  attempt: Attempt,
  now: number
) {
  if (!validAttempt(attempt, now)) {
    return yield* new ReportUnavailable();
  }
  const ledger = yield* HistoryLedger;
  yield* ledger.append(path, attempt);
  return { status: "recorded" };
});

const decodeRow = Schema.decodeUnknownEffect(
  Schema.Struct({
    finished: Schema.BigInt,
    passed: Schema.Literals([0n, 1n]),
    point: Schema.NullOr(Schema.BigInt),
    started: Schema.optionalKey(Schema.Unknown),
  })
);

const readEvent = Effect.fnUntraced(function* readEvent(
  raw: unknown,
  kind: Kind,
  now: number
): Effect.fn.Return<HistoryEvent, ReportUnavailable> {
  const { finished, point, passed, started } = yield* decodeRow(raw).pipe(
    Effect.mapError(() => new ReportUnavailable())
  );
  if (
    finished <= 0n ||
    finished > now ||
    (point !== null && (point <= 0n || point > finished)) ||
    (passed === 1n && point === null)
  ) {
    return yield* new ReportUnavailable();
  }
  const event = {
    finished: Number(finished),
    passed: passed === 1n,
    point: point === null ? null : Number(point),
  };
  if (kind === "backup") {
    return event;
  }
  const start = yield* Schema.decodeUnknownEffect(Schema.BigInt)(started).pipe(
    Effect.mapError(() => new ReportUnavailable())
  );
  if (start < (point ?? 1n) || start >= finished) {
    return yield* new ReportUnavailable();
  }
  return { ...event, seconds: Number(finished - start) };
});

export const readHistory = Effect.fnUntraced(function* readHistory(
  path: string,
  now: number
) {
  const ledger = yield* HistoryLedger;
  const rows = yield* ledger.read(path);
  const recent = (destination: Destination, kind: Kind) =>
    Effect.forEach(
      rows[destination][kind],
      (row) => readEvent(row, kind, now),
      {}
    ).pipe(
      Effect.map((events) => ({
        last_pass: events.find((event) => event.passed) ?? null,
        recent: events.slice(0, 7),
      }))
    );
  const readDestination = (destination: Destination) =>
    Effect.all({
      backup: recent(destination, "backup"),
      drill: recent(destination, "drill"),
    });
  return {
    format: 1,
    local: yield* readDestination("local"),
    observed_at: now,
    offsite: yield* readDestination("offsite"),
  };
});

const usage = [
  "history.ts DATABASE {init,summary}",
  "       history.ts DATABASE backup {local,offsite} --finished SECONDS [--point SECONDS] (--passed | --failed)",
  "       history.ts DATABASE drill {local,offsite} --started SECONDS --finished SECONDS [--point SECONDS] (--passed | --failed) [--files] [--isolated] [--library] [--privacy]",
].join("\n");

const Timestamp = Schema.String.check(
  Schema.makeFilter((value) => /^[+-]?\d+(?:_\d+)*$/u.test(value.trim()))
).pipe(
  Schema.decodeTo(Schema.BigInt, {
    decode: SchemaGetter.transform((value) =>
      BigInt(value.replaceAll("_", ""))
    ),
    encode: SchemaGetter.transform(String),
  })
);
const timestamp = (name: string) =>
  Flag.String(name).pipe(
    Flag.atLeast(1),
    Flag.withSchema(
      Schema.Array(Schema.String).pipe(
        Schema.decodeTo(Timestamp, {
          decode: SchemaGetter.transform((values) => values.at(-1) ?? ""),
          encode: SchemaGetter.transform((value): readonly [string] => [value]),
        })
      )
    )
  );
const drillChecks = ["files", "isolated", "library", "privacy"] as const;
const toggle = (name: string) =>
  Flag.Boolean(name).pipe(
    Flag.withoutNegation,
    Flag.withOptionalValue("true"),
    Flag.atLeast(0),
    Flag.map((values) => values.length > 0)
  );
const switches = new Set<string>(["failed", "passed", ...drillChecks]);
const databaseArgument = Argument.String("database");
const attemptArgs = {
  database: databaseArgument,
  destination: Argument.Literals("destination", destinations),
  failed: toggle("failed"),
  finished: timestamp("finished"),
  passed: toggle("passed"),
  point: timestamp("point").pipe(Flag.optional),
};

const output = <A>(
  program: Effect.Effect<A, ReportUnavailable, HistoryLedger>
) =>
  reportOutcome(
    program.pipe(Effect.flatMap((value) => Console.log(JSON.stringify(value)))),
    Console.log('{"status": "unavailable"}')
  );

const now = Clock.currentTimeMillis.pipe(
  Effect.map((time) => Math.floor(time / 1000))
);
const init = Command.make(
  "init",
  { database: databaseArgument },
  ({ database }) =>
    output(
      HistoryLedger.use((ledger) => ledger.initialize(database)).pipe(
        Effect.as({ status: "initialized" })
      )
    )
);
const summary = Command.make(
  "summary",
  { database: databaseArgument },
  ({ database }) =>
    output(now.pipe(Effect.flatMap((time) => readHistory(database, time))))
);
const recordCommand = (
  kind: Kind,
  {
    database,
    destination,
    failed,
    finished,
    passed,
    point,
  }: {
    readonly database: string;
    readonly destination: Destination;
    readonly failed: boolean;
    readonly finished: bigint;
    readonly passed: boolean;
    readonly point: Option.Option<bigint>;
  },
  started: bigint | null,
  confirmed: boolean
) =>
  failed === passed
    ? reportUsageError(usage)
    : output(
        now.pipe(
          Effect.flatMap((time) =>
            recordHistory(
              database,
              {
                confirmed,
                destination,
                finished,
                kind,
                passed,
                point: Option.getOrNull(point),
                started,
              },
              time
            )
          )
        )
      );
const backup = Command.make("backup", attemptArgs, (args) =>
  recordCommand("backup", args, null, false)
);
const drill = Command.make(
  "drill",
  {
    ...attemptArgs,
    files: toggle("files"),
    isolated: toggle("isolated"),
    library: toggle("library"),
    privacy: toggle("privacy"),
    started: timestamp("started"),
  },
  (args) =>
    recordCommand(
      "drill",
      args,
      args.started,
      args.files && args.isolated && args.library && args.privacy
    )
);

const command = Command.make("history", {}, () => reportUsageError(usage)).pipe(
  Command.withSubcommands([init, summary, backup, drill]),
  Command.provide(HistoryLedgerLive)
);

const prepareAttempt = (args: readonly string[]) => {
  const result: string[] = [];
  let index = 0;
  while (index < args.length) {
    const arg = args[index] ?? "";
    if (arg === "--") {
      result.push(...args.slice(index));
      break;
    }
    const equals = arg.indexOf("=");
    if (
      equals !== -1 &&
      arg.startsWith("--") &&
      switches.has(arg.slice(2, equals))
    ) {
      return;
    }
    const next = args[index + 1];
    if (
      (arg === "--finished" || arg === "--point" || arg === "--started") &&
      next !== undefined &&
      /^-\d/u.test(next)
    ) {
      result.push(`${arg}=${next}`);
      index += 2;
    } else {
      if (/^-\.\d/u.test(arg)) {
        return;
      }
      result.push(arg);
      index += 1;
    }
  }
  return result;
};

const prepareArgs = (args: readonly string[]) => {
  if (args.includes("--help") || args.includes("-h")) {
    return ["--help"];
  }
  const [path, operation, ...rest] = args;
  if (path === undefined || path.startsWith("-")) {
    return [];
  }
  switch (operation) {
    case "init":
    case "summary": {
      return rest.length === 0 ? [operation, path] : [];
    }
    case "backup":
    case "drill": {
      // The CLI parser expects subcommands before their positional arguments.
      const attempt = prepareAttempt(rest);
      return attempt === undefined ? [] : [operation, path, ...attempt];
    }
    default: {
      return [];
    }
  }
};

export const runHistoryCli = () =>
  runReportCommand(command, usage, { prepareArgs });

if (isMain(import.meta.url)) {
  runHistoryCli();
}
