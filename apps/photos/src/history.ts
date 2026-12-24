import { closeSync, lstatSync, openSync, realpathSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { Clock, Console, Effect } from "effect";

import {
  isReportMain,
  ReportUnavailable,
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
const kinds = ["backup", "drill"] as const;
type Destination = (typeof destinations)[number];
type Kind = (typeof kinds)[number];
interface Attempt {
  destination: Destination;
  kind: Kind;
  finished: bigint;
  point: bigint | null;
  passed: boolean;
  started: bigint | null;
  confirmed: boolean;
}
type Command = { kind: "init" } | { kind: "summary" } | Attempt;
interface Event {
  finished: number;
  passed: boolean;
  point: number | null;
  seconds?: number;
}

const sqlite = <A>(run: () => A) =>
  Effect.try({ catch: () => new ReportUnavailable(), try: run });

const useLedger = <A>(
  path: string,
  mode: "init" | "ro" | "rw",
  use: (db: DatabaseSync) => A
) =>
  Effect.acquireUseRelease(
    sqlite(() => {
      if (mode === "init") {
        closeSync(openSync(path, "wx", 0o600));
      }
      const info = lstatSync(path);
      if (
        !info.isFile() ||
        info.mode % 0o100 !== 0 ||
        info.uid !== process.getuid?.()
      ) {
        throw new ReportUnavailable();
      }
      const url = pathToFileURL(realpathSync(path));
      url.searchParams.set("mode", mode === "ro" ? "ro" : "rw");
      return new DatabaseSync(url, {
        readOnly: mode === "ro",
        timeout: 5000,
      });
    }),
    (db) => sqlite(() => use(db)),
    (db) => sqlite(() => db.close()).pipe(Effect.ignore)
  );

const record = (db: DatabaseSync, attempt: Attempt, now: number) => {
  const { kind, destination, finished, point, started, passed, confirmed } =
    attempt;
  if (
    finished <= 0n ||
    finished > now ||
    (point !== null && (point <= 0n || point > finished)) ||
    (passed && point === null) ||
    (kind === "drill" &&
      (started === null ||
        started <= 0n ||
        started >= finished ||
        (point !== null && point > started) ||
        (passed && !confirmed)))
  ) {
    throw new ReportUnavailable();
  }
  db.prepare("INSERT INTO attempts VALUES (?, ?, ?, ?, ?, ?)").run(
    destination,
    kind,
    finished,
    point,
    started,
    Number(passed)
  );
  return { status: "recorded" };
};

const recent = (
  db: DatabaseSync,
  destination: Destination,
  kind: Kind,
  now: number
) => {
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
  const events: Event[] = statement
    .all(destination, kind, destination, kind, destination, kind)
    .map(({ finished, point, started, passed }) => {
      if (
        typeof finished !== "bigint" ||
        finished <= 0n ||
        finished > now ||
        (passed !== 0n && passed !== 1n) ||
        (point !== null &&
          (typeof point !== "bigint" || point <= 0n || point > finished)) ||
        (passed === 1n && point === null)
      ) {
        throw new ReportUnavailable();
      }
      const event: Event = {
        finished: Number(finished),
        passed: passed === 1n,
        point: point === null ? null : Number(point),
      };
      if (kind === "drill") {
        if (
          typeof started !== "bigint" ||
          started < (point ?? 1n) ||
          started >= finished
        ) {
          throw new ReportUnavailable();
        }
        event.seconds = Number(finished - started);
      }
      return event;
    });
  return {
    last_pass: events.find((event) => event.passed) ?? null,
    recent: events.slice(0, 7),
  };
};

export const readHistory = (path: string, now: number) =>
  useLedger(path, "ro", (db) => {
    db.exec("BEGIN");
    const readDestination = (destination: Destination) => ({
      backup: recent(db, destination, "backup", now),
      drill: recent(db, destination, "drill", now),
    });
    return {
      format: 1,
      local: readDestination("local"),
      observed_at: now,
      offsite: readDestination("offsite"),
    };
  });

const runHistory = (
  path: string,
  command: Command,
  now: number
): Effect.Effect<
  { status: string } | Effect.Success<ReturnType<typeof readHistory>>,
  ReportUnavailable
> => {
  switch (command.kind) {
    case "init": {
      return useLedger(path, "init", (db) => {
        db.exec(schema);
        return { status: "initialized" };
      });
    }
    case "summary": {
      return readHistory(path, now);
    }
    default: {
      return useLedger(path, "rw", (db) => record(db, command, now));
    }
  }
};

const usage = [
  "history.ts DATABASE {init,summary}",
  "       history.ts DATABASE backup {local,offsite} --finished SECONDS [--point SECONDS] (--passed | --failed)",
  "       history.ts DATABASE drill {local,offsite} --started SECONDS --finished SECONDS [--point SECONDS] (--passed | --failed) [--files] [--isolated] [--library] [--privacy]",
].join("\n");
const checks = {
  files: { type: "boolean" },
  isolated: { type: "boolean" },
  library: { type: "boolean" },
  privacy: { type: "boolean" },
} as const;
const integer = (value: string) => {
  if (!/^[+-]?\d+(?:_\d+)*$/u.test(value.trim())) {
    throw new Error("Expected integer timestamp");
  }
  return BigInt(value.replaceAll("_", ""));
};

const bindNegativeValues = (args: string[]) => {
  const result: string[] = [];
  let index = 0;
  while (index < args.length) {
    const arg = args[index] ?? "";
    if (arg === "--") {
      result.push(...args.slice(index));
      break;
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
      result.push(arg);
      index += 1;
    }
  }
  return result;
};

const attemptOptions = {
  failed: { type: "boolean" },
  finished: { type: "string" },
  passed: { type: "boolean" },
  point: { type: "string" },
} as const;
const drillOptions = {
  ...attemptOptions,
  ...checks,
  started: { type: "string" },
} as const;

const parseAttempt = (kind: Kind, args: string[]): Attempt => {
  const config = { allowPositionals: true, args: bindNegativeValues(args) };
  const drill =
    kind === "drill"
      ? parseArgs({ ...config, options: drillOptions })
      : undefined;
  const { positionals, values } =
    drill ?? parseArgs({ ...config, options: attemptOptions });
  const [destination] = positionals;
  const started = drill?.values.started;
  if (
    positionals.length !== 1 ||
    (destination !== destinations[0] && destination !== destinations[1]) ||
    values.finished === undefined ||
    Boolean(values.passed) === Boolean(values.failed) ||
    (kind === "drill" && started === undefined)
  ) {
    throw new Error("Invalid attempt arguments");
  }
  return {
    confirmed:
      drill !== undefined &&
      Object.keys(checks).every(
        (check) => drill.values[check as keyof typeof checks] === true
      ),
    destination,
    finished: integer(values.finished),
    kind,
    passed: Boolean(values.passed),
    point: values.point === undefined ? null : integer(values.point),
    started: started === undefined ? null : integer(started),
  };
};

const parse = (
  argv: string[]
): { path: string; command: Command } | undefined => {
  const [path, kind, ...args] = argv;
  if (argv.includes("--help") || argv.includes("-h")) {
    return;
  }
  if (path === undefined || path.startsWith("-")) {
    throw new Error("Expected database path");
  }
  if ((kind === "init" || kind === "summary") && args.length === 0) {
    return { command: { kind }, path };
  }
  if (kind !== "backup" && kind !== "drill") {
    throw new Error("Expected ledger subcommand");
  }
  return { command: parseAttempt(kind, args), path };
};

export const runHistoryCli = () =>
  runReportCommand(
    parse,
    ({ path, command }) =>
      Clock.currentTimeMillis.pipe(
        Effect.flatMap((time) =>
          runHistory(path, command, Math.floor(time / 1000))
        ),
        Effect.map((report) => JSON.stringify(report)),
        Effect.flatMap(Console.log)
      ),
    usage,
    Console.log('{"status": "unavailable"}')
  );

if (isReportMain(import.meta.url)) {
  process.exitCode = await runHistoryCli();
}
