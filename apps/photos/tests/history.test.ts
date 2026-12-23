import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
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
import type { TestContext } from "node:test";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../src/history.ts", import.meta.url));
const empty = { recent: [], last_pass: null };

const fixture = (t: TestContext) => {
  const directory = mkdtempSync(path.join(tmpdir(), "photos-history-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const db = path.join(directory, "private?#.db");
  const invoke = (...args: string[]) =>
    spawnSync(process.execPath, [cli, db, ...args], { encoding: "utf-8" });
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
  return { db, invoke, command, python };
};

test("unavailable and empty histories are distinct", (t) => {
  const { db, command } = fixture(t);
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
  command(1, "summary");
  rmSync(db);
  writeFileSync(db, "private data", { mode: 0o600 });
  command(1, "summary");
  rmSync(db);
  symlinkSync("missing", db);
  command(1, "summary");
});

test("isolates destinations and retains the latest success beyond seven attempts", (t) => {
  const { command } = fixture(t);
  command(0, "init");
  command(0, "backup", "local", "--finished", 10, "--point", 1, "--passed");
  command(1, "backup", "local", "--finished", 10, "--failed");
  for (let finished = 11; finished < 20; finished += 1) {
    command(0, "backup", "local", "--finished", finished, "--failed");
  }
  const { local, offsite } = command(0, "summary");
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

test("requires all four explicit confirmations for a passed drill", (t) => {
  const { command } = fixture(t);
  command(0, "init");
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
  command(
    0,
    "drill",
    "offsite",
    "--started",
    100,
    "--finished",
    120,
    "--failed"
  );
  const { offsite } = command(0, "summary");
  assert.deepEqual(offsite.drill.last_pass, {
    finished: 80,
    passed: true,
    point: 10,
    seconds: 60,
  });
  assert.equal(offsite.drill.recent[0].passed, false);
});

test("rejects invalid dates and distinguishes usage errors", (t) => {
  const { command, invoke } = fixture(t);
  command(0, "init");
  command(1, "backup", "local", "--finished", 10, "--passed");
  command(1, "backup", "local", "--point", 11, "--finished", 10, "--passed");
  command(1, "backup", "local", "--finished", 10 ** 20, "--failed");
  command(1, "backup", "local", "--finished", -10, "--failed");
  command(1, "drill", "local", "--started", 10, "--finished", 9, "--failed");
  for (const args of [
    [],
    ["backup", "local", "--finished", "10"],
    ["backup", "local", "--finished", "10", "--passed", "--failed"],
    ["backup", "local", "--finished", "private", "--failed"],
  ]) {
    const invalid = invoke(...args);
    assert.equal(invalid.status, 2);
    assert.equal(invalid.stdout, "");
    assert.match(invalid.stderr, /^usage:/u);
    assert.doesNotMatch(invalid.stderr, /private/u);
  }
  assert.equal(invoke("--help").status, 0);
});

test("reads and writes the old Python SQLite schema without conversion", (t) => {
  const { db, command, python } = fixture(t);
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
  assert.deepEqual(command(0, "summary").local.backup.last_pass, {
    finished: 100,
    point: 90,
    passed: true,
  });
  assert.deepEqual(
    command(0, "backup", "local", "--finished", 110, "--failed"),
    { status: "recorded" }
  );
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
  assert.deepEqual(command(0, "summary").offsite.drill.last_pass, {
    finished: 300,
    point: 250,
    passed: true,
    seconds: 25,
  });
  python(
    `${connection} db.execute("UPDATE attempts SET started=275.5 WHERE finished=300")`
  );
  assert.deepEqual(command(1, "summary"), { status: "unavailable" });

  rmSync(db);
  command(0, "init");
  assert.equal(
    python(
      `${connection} print(db.execute("SELECT sql FROM sqlite_schema WHERE name='attempts'").fetchone()[0])`
    ),
    `${legacySchema}\n`
  );
});
