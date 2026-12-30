import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { it as test, onTestFinished } from "@effect/vitest";
import { Effect, Layer } from "effect";

import {
  HistoryLedger,
  HistoryLedgerLive,
  readHistory,
  recordHistory,
} from "../src/history.ts";
import { ReportUnavailable } from "../src/report-command.ts";
import { invokeFixtureCli } from "./fixtures.ts";

const empty = { recent: [], last_pass: null };
const observedAt = 1000;

type Attempt = Parameters<typeof recordHistory>[1];

const backup = (finished: bigint, fields: Partial<Attempt> = {}): Attempt => ({
  confirmed: false,
  destination: "local",
  finished,
  kind: "backup",
  passed: false,
  point: null,
  started: null,
  ...fields,
});

test.effect("validates attempts and stored rows outside the ledger layer", () =>
  Effect.gen(function* checkHistory() {
    const database = "/unused.db";
    const written: unknown[] = [];
    let rows: readonly unknown[] = [];
    let available = true;
    const ledger = Layer.succeed(HistoryLedger, {
      append: (ledgerPath, attempt) =>
        Effect.sync(() => {
          written.push([ledgerPath, attempt]);
        }),
      initialize: () => Effect.die("unexpected initialization"),
      read: (ledgerPath) =>
        Effect.suspend(() => {
          assert.equal(ledgerPath, database);
          return available
            ? Effect.succeed({
                local: { backup: rows, drill: [] },
                offsite: { backup: [], drill: [] },
              })
            : Effect.fail(new ReportUnavailable());
        }),
    });
    const attempt = {
      confirmed: false,
      destination: "local",
      finished: 10n,
      kind: "backup",
      passed: true,
      point: 5n,
      started: null,
    } as const;
    const record = (now: number) =>
      recordHistory(database, attempt, now).pipe(Effect.provide(ledger));
    assert.ok((yield* Effect.flip(record(9))) instanceof ReportUnavailable);
    assert.deepEqual(written, []);
    assert.deepEqual(yield* record(10), { status: "recorded" });
    assert.deepEqual(written, [[database, attempt]]);

    const read = readHistory(database, 10).pipe(Effect.provide(ledger));
    assert.deepEqual((yield* read).local.backup, empty);
    rows = [{ finished: 10n, passed: 1n, point: 5n, started: null }];
    const event = { finished: 10, passed: true, point: 5 };
    assert.deepEqual((yield* read).local.backup, {
      last_pass: event,
      recent: [event],
    });
    rows = [{ finished: 10n, passed: 1n, point: "private" }];
    assert.ok((yield* Effect.flip(read)) instanceof ReportUnavailable);
    available = false;
    assert.ok((yield* Effect.flip(read)) instanceof ReportUnavailable);
  })
);

const fixture = () => {
  const directory = mkdtempSync(path.join(tmpdir(), "photos-history-"));
  onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
  const db = path.join(directory, "private?#.db");
  const invoke = (...args: string[]) =>
    invokeFixtureCli("history", db, ...args);
  const command = (code: number, ...args: (number | string)[]) => {
    const result = invoke(...args.map(String));
    assert.equal(result.status, code, result.stderr);
    assert.equal(result.stderr, "");
    assert.doesNotMatch(result.stdout, /private/u);
    assert.ok(!result.stdout.includes(directory));
    return JSON.parse(result.stdout);
  };
  const python = (code: string) =>
    execFileSync("python3", ["-c", code, db], { encoding: "utf-8" });
  const run = <A>(effect: Effect.Effect<A, ReportUnavailable, HistoryLedger>) =>
    Effect.runSync(effect.pipe(Effect.provide(HistoryLedgerLive)));
  return {
    command,
    db,
    init: () => run(HistoryLedger.use((ledger) => ledger.initialize(db))),
    invoke,
    python,
    read: () => run(readHistory(db, observedAt)),
    record: (attempt: Attempt) => run(recordHistory(db, attempt, observedAt)),
  };
};

test("unavailable and empty histories are distinct", () => {
  const { db, command, read } = fixture();
  assert.deepEqual(command(1, "summary"), { status: "unavailable" });
  assert.ok(!existsSync(db));
  assert.deepEqual(command(0, "init"), { status: "initialized" });
  assert.equal(statSync(db).mode % 0o1000, 0o600);
  assert.deepEqual(command(1, "init"), { status: "unavailable" });
  assert.deepEqual(command(0, "summary").local, {
    backup: empty,
    drill: empty,
  });
  chmodSync(db, 0o644);
  assert.throws(read, ReportUnavailable);
  rmSync(db);
  writeFileSync(db, "private data", { mode: 0o600 });
  assert.throws(read, ReportUnavailable);
  rmSync(db);
  symlinkSync("missing", db);
  assert.throws(read, ReportUnavailable);
});

test("isolates destinations and retains the latest success beyond seven attempts", () => {
  const { command, init, read, record } = fixture();
  init();
  assert.deepEqual(
    command(0, "backup", "local", "--finished", 10, "--point", 1, "--passed"),
    { status: "recorded" }
  );
  assert.throws(() => record(backup(10n)), ReportUnavailable);
  for (let finished = 11n; finished < 20n; finished += 1n) {
    record(backup(finished));
  }
  const { local, offsite } = read();
  assert.deepEqual(
    local.backup.recent.map((event: { finished: number }) => event.finished),
    [19, 18, 17, 16, 15, 14, 13]
  );
  assert.deepEqual(local.backup.last_pass, {
    finished: 10,
    point: 1,
    passed: true,
  });
  assert.equal(local.drill.last_pass, null);
  assert.deepEqual(offsite.backup.recent, []);
});

test("requires all four explicit confirmations for a passed drill", () => {
  const { command, init, read, record } = fixture();
  init();
  const drill = [
    "drill",
    "offsite",
    "--point",
    10,
    "--started",
    20,
    "--finished",
    80,
  ];
  const checks = ["--files", "--isolated", "--library", "--privacy"];
  for (const missing of checks) {
    command(
      1,
      ...drill,
      "--passed",
      ...checks.filter((check) => check !== missing)
    );
  }
  command(0, ...drill, "--passed", ...checks);
  record(
    backup(120n, { destination: "offsite", kind: "drill", started: 100n })
  );
  const { offsite } = read();
  assert.deepEqual(offsite.drill.last_pass, {
    finished: 80,
    passed: true,
    point: 10,
    seconds: 60,
  });
  assert.equal(offsite.drill.recent[0]?.passed, false);
});

test("rejects invalid dates and distinguishes usage errors", () => {
  const { command, init, invoke, record } = fixture();
  init();
  for (const attempt of [
    backup(10n, { passed: true }),
    backup(10n, { passed: true, point: 11n }),
    backup(10n ** 20n),
    backup(9n, { kind: "drill", started: 10n }),
  ]) {
    assert.throws(() => record(attempt), ReportUnavailable);
  }
  command(1, "backup", "local", "--finished", -10, "--failed");
  for (const args of [
    [],
    ["backup", "local", "--finished", "10"],
    ["backup", "local", "--finished", "10", "--passed", "--failed"],
    ["backup", "local", "--finished", "10", "--failed=true"],
    ["backup", "local", "--finished", "10", "--failed", "true"],
    ["backup", "local", "--finished", "private", "--failed"],
  ]) {
    const invalid = invoke(...args);
    assert.equal(invalid.status, 2);
    assert.equal(invalid.stdout, "");
    assert.match(invalid.stderr, /^usage:/u);
    assert.doesNotMatch(invalid.stderr, /private/u);
  }
  assert.equal(invoke("--help").status, 0);
  command(
    0,
    "backup",
    "local",
    "--finished",
    "unused",
    "--finished",
    10,
    "--failed",
    "--failed"
  );
});

test("reads and writes the old Python SQLite schema without conversion", () => {
  const { db, init, python, read, record } = fixture();
  writeFileSync(db, "", { mode: 0o600 });
  const legacySchema = `CREATE TABLE attempts (
    destination TEXT NOT NULL,
    kind TEXT NOT NULL,
    finished INTEGER NOT NULL,
    point INTEGER,
    started INTEGER,
    passed INTEGER NOT NULL,
    PRIMARY KEY (destination, kind, finished)
)`;
  const connection =
    "import sqlite3, sys\nwith sqlite3.connect(sys.argv[1]) as db:\n";
  python(`${connection} db.execute("""${legacySchema}""")
 db.execute("INSERT INTO attempts VALUES ('local', 'backup', 100, 90, NULL, 1)")`);
  assert.deepEqual(read().local.backup.last_pass, {
    finished: 100,
    point: 90,
    passed: true,
  });
  assert.deepEqual(record(backup(110n)), { status: "recorded" });
  assert.equal(
    python(
      `${connection} print(db.execute("SELECT sql FROM sqlite_schema WHERE name='attempts'").fetchone()[0])`
    ),
    `${legacySchema}\n`
  );
  assert.equal(
    python(`${connection} print(db.execute("SELECT * FROM attempts WHERE finished=110").fetchone())
 db.execute("INSERT INTO attempts VALUES ('offsite', 'drill', 300, 250, 275, 1)")`),
    "('local', 'backup', 110, None, None, 0)\n"
  );
  assert.deepEqual(read().offsite.drill.last_pass, {
    finished: 300,
    point: 250,
    passed: true,
    seconds: 25,
  });
  python(
    `${connection} db.execute("UPDATE attempts SET started=275.5 WHERE finished=300")`
  );
  assert.throws(read, ReportUnavailable);

  rmSync(db);
  init();
  assert.equal(
    python(
      `${connection} print(db.execute("SELECT sql FROM sqlite_schema WHERE name='attempts'").fetchone()[0])`
    ),
    `${legacySchema}\n`
  );
});
