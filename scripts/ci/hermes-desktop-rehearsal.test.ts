import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, expect, it } from "vitest";
import { parseAllDocuments } from "yaml";

const trial = path.resolve(
  import.meta.dirname,
  "../../deploy/hermes/trial/desktop"
);
const paidKeys = ["OPENAI_API_KEY", "ANTHROPIC_API_KEY", "OPENROUTER_API_KEY"];
const config = { model: { provider: "openai-codex" } };
const defaultAuth = { token: "synthetic-default", version: 1 };
const homelabAuth = { token: "synthetic-homelab", version: 1 };

let volume: string;
let state: string;
let homelab: string;

const write = (file: string, value: unknown) =>
  writeFileSync(file, JSON.stringify(value));

const rehearsal = () =>
  spawnSync("python3", [path.join(trial, "check-rehearsal.py"), state], {
    encoding: "utf-8",
  });

const rejectRehearsal = (message: string) =>
  expect(rehearsal()).toMatchObject({ status: 1, stderr: `${message}\n` });

beforeEach(() => {
  volume = mkdtempSync(path.join(tmpdir(), "hermes-rehearsal-"));
  state = path.join(volume, "state");
  homelab = path.join(state, "profiles", "homelab");
  mkdirSync(homelab, { recursive: true });
  write(path.join(state, "config.yaml"), config);
  write(path.join(homelab, "config.yaml"), config);
  write(path.join(state, "auth.json"), defaultAuth);
});

afterEach(() => {
  rmSync(volume, { force: true, recursive: true });
});

it("renders a mandatory rehearsal before credential bootstrap, without paid keys", () => {
  const rendered = execFileSync("kubectl", ["kustomize", trial], {
    encoding: "utf-8",
    env: { ...process.env, KUBECONFIG: "/dev/null" },
  });
  const documents = parseAllDocuments(rendered);
  expect(documents.flatMap((document) => document.errors)).toStrictEqual([]);
  const deployment = documents
    .map((document) => document.toJS() as { kind: string })
    .find((resource) => resource.kind === "Deployment");
  const serialized = JSON.stringify(deployment);
  expect(serialized).not.toMatch(/(?:OPENAI|ANTHROPIC|OPENROUTER)_API_KEY/u);
  expect(deployment).toMatchObject({
    spec: {
      template: {
        spec: {
          initContainers: [
            {
              args: [
                expect.stringContaining(
                  "python /bootstrap/check-rehearsal.py /volume/state\nexec python /bootstrap/profile-env.py /profile-env"
                ),
              ],
              command: ["/bin/sh", "-ec"],
              name: "prepare-state",
            },
          ],
        },
      },
    },
  });
  expect(rendered).toContain("check-rehearsal.py: |");
});

it.each(["", "DEFAULT_", "HOMELAB_"])(
  "rejects every paid provider environment key with prefix %j, even if empty",
  (prefix) => {
    for (const key of paidKeys) {
      const name = `${prefix}${key}`;
      expect(
        spawnSync("python3", [path.join(trial, "profile-env.py"), volume], {
          encoding: "utf-8",
          env: { PATH: process.env.PATH, [name]: "" },
        })
      ).toMatchObject({
        status: 1,
        stderr: `Paid provider environment variable is not allowed: ${name}\n`,
      });
    }
  }
);

it("allows the supported subscription grant fallback without copying a store", () => {
  expect(rehearsal()).toMatchObject({ status: 0, stderr: "" });
});

it("rejects an extra profile that could bypass rehearsal checks", () => {
  mkdirSync(path.join(state, "profiles", "extra"));
  rejectRehearsal("profiles: only the homelab profile is allowed");
});

it("allows distinct profile auth stores and paused jobs in either job store", () => {
  write(path.join(homelab, "auth.json"), homelabAuth);
  mkdirSync(path.join(homelab, "cron"));
  write(path.join(homelab, "cron", "jobs.json"), {
    jobs: [{ enabled: false, state: "paused" }],
  });
  write(path.join(state, "jobs.json"), [{ status: "disabled" }]);
  expect(rehearsal()).toMatchObject({ status: 0, stderr: "" });
});

it.each([
  [
    { model: { provider: "openrouter" } },
    "model.provider must be openai-codex",
  ],
  [
    {
      ...config,
      fallback_providers: [{ model: "sample", provider: "anthropic" }],
    },
    "fallback providers and models are not allowed",
  ],
  [
    { model: { ...config.model, fallback_model: "sample" } },
    "fallback providers and models are not allowed",
  ],
  [
    { model: { ...config.model, api_key: "synthetic" } },
    "paid provider API key fields are not allowed",
  ],
  ...["/Users/fixture", "/opt/homebrew/bin", "/Applications/Fixture.app"].map(
    (cwd) =>
      [{ ...config, terminal: { cwd } }, "macOS paths are not allowed"] as const
  ),
] as const)("rejects unsafe profile config %#", (value, message) => {
  write(path.join(homelab, "config.yaml"), value);
  rejectRehearsal(`homelab/config.yaml: ${message}`);
});

it("rejects missing default auth even when homelab has its own", () => {
  rmSync(path.join(state, "auth.json"));
  write(path.join(homelab, "auth.json"), homelabAuth);
  rejectRehearsal("default/auth.json: missing required file or directory");
});

it.each(["default", "homelab"])(
  "rejects a symlinked %s auth file",
  (profile) => {
    const auth = path.join(
      profile === "default" ? state : homelab,
      "auth.json"
    );
    rmSync(auth, { force: true });
    const target = path.join(volume, "other.json");
    write(target, homelabAuth);
    symlinkSync(target, auth);
    rejectRehearsal(
      `${profile}/auth.json: expected a regular path, not a symlink or special file`
    );
  }
);

it.each([
  JSON.stringify(defaultAuth),
  '{ "version": 1, "token": "synthetic-default" }',
])("rejects identical auth content regardless of serialization", (copy) => {
  writeFileSync(path.join(homelab, "auth.json"), copy);
  rejectRehearsal("default and homelab auth.json must have distinct contents");
});

it.each([
  ["{}", "expected a non-empty auth object"],
  ["{broken", "invalid JSON"],
])("rejects a present but invalid homelab auth file", (value, message) => {
  writeFileSync(path.join(homelab, "auth.json"), value);
  rejectRehearsal(`homelab/auth.json: ${message}`);
});

it.each([
  ["cron/jobs.json", { enabled: true }],
  ["jobs.json", { active: true, enabled: false }],
  ["jobs.json", { id: "unknown-state" }],
])("rejects active or ambiguous jobs in %s", (file, job) => {
  mkdirSync(path.join(homelab, "cron"));
  write(path.join(homelab, file), { jobs: [job] });
  rejectRehearsal(
    `homelab/${file}: cron jobs must be explicitly paused or disabled`
  );
});

it("accepts a completed job state only when the job is disabled", () => {
  const jobs = path.join(homelab, "jobs.json");
  write(jobs, { jobs: [{ enabled: false, state: "completed" }] });
  expect(rehearsal()).toMatchObject({ status: 0, stderr: "" });
});

it.each([
  { enabled: true, state: "completed" },
  { state: "completed" },
  { status: "completed" },
  { enabled: false, status: "completed" },
])("rejects a cron job without a valid disabled state (%j)", (job) => {
  write(path.join(homelab, "jobs.json"), { jobs: [job] });
  rejectRehearsal(
    "homelab/jobs.json: cron jobs must be explicitly paused or disabled"
  );
});

it("rejects a corrupt SQLite database", () => {
  writeFileSync(path.join(homelab, "state.db"), "not SQLite");
  rejectRehearsal("homelab/state.db: cannot read or validate file");
});

it("accepts a clean WAL database in a read-only directory", () => {
  const database = path.join(homelab, "state.db");
  execFileSync("python3", [
    "-c",
    String.raw`
import sqlite3
import sys
from contextlib import closing

with closing(sqlite3.connect(sys.argv[1])) as db:
    assert db.execute("PRAGMA journal_mode=WAL").fetchone() == ("wal",)
    db.execute("CREATE TABLE sessions (turn_started_at REAL)")
`,
    database,
  ]);
  expect(existsSync(`${database}-wal`)).toBe(false);
  expect(existsSync(`${database}-shm`)).toBe(false);
  chmodSync(homelab, 0o500);
  try {
    expect(rehearsal()).toMatchObject({ status: 0, stderr: "" });
    expect(existsSync(`${database}-wal`)).toBe(false);
    expect(existsSync(`${database}-shm`)).toBe(false);
  } finally {
    chmodSync(homelab, 0o700);
  }
});

it("rejects a pending rollback journal in a read-only directory", () => {
  const database = path.join(homelab, "state.db");
  execFileSync("python3", [
    "-c",
    String.raw`
import os
import sqlite3
import sys

db = sqlite3.connect(sys.argv[1])
assert db.execute("PRAGMA journal_mode=DELETE").fetchone() == ("delete",)
db.execute("CREATE TABLE sessions (turn_started_at REAL)")
db.commit()
db.execute("INSERT INTO sessions VALUES (1)")
os._exit(0)
`,
    database,
  ]);
  expect(existsSync(`${database}-journal`)).toBe(true);
  chmodSync(homelab, 0o500);
  try {
    rejectRehearsal(
      "homelab/state.db: SQLite rollback journal must be recovered before rehearsal"
    );
    expect(existsSync(`${database}-journal`)).toBe(true);
  } finally {
    chmodSync(homelab, 0o700);
  }
});

it("accepts a scratch copy upgraded from schema 35 without mutating the source", () => {
  writeFileSync(path.join(volume, ".hermes-state"), "hermes-desktop\n");
  const fixture = String.raw`
import sqlite3
import sys
from contextlib import closing
from pathlib import Path

volume = Path(sys.argv[1])
stage = sys.argv[2]
state = volume / "state"
default = state / "state.db"
candidate = state / "profiles/homelab/state.db"
original = volume / "source.db"

def inspect(path):
    with closing(sqlite3.connect(path)) as db:
        assert db.execute("PRAGMA integrity_check").fetchall() == [("ok",)]
        assert db.execute("PRAGMA user_version").fetchone() == (35,)
        assert db.execute("SELECT id, title FROM sessions").fetchall() == [(1, "synthetic")]
        return [row[1] for row in db.execute("PRAGMA table_info(sessions)")]

if stage == "create":
    with closing(sqlite3.connect(original)) as db:
        db.executescript("""
            PRAGMA user_version = 35;
            CREATE TABLE sessions (id INTEGER PRIMARY KEY, title TEXT);
            INSERT INTO sessions VALUES (1, 'synthetic');
        """)
        with closing(sqlite3.connect(candidate)) as scratch:
            db.backup(scratch)
        with closing(sqlite3.connect(default)) as scratch:
            db.backup(scratch)
            scratch.execute("ALTER TABLE sessions ADD COLUMN turn_started_at REAL")
    assert inspect(candidate) == ["id", "title"]
elif stage == "upgrade":
    with closing(sqlite3.connect(candidate)) as scratch:
        scratch.execute("ALTER TABLE sessions ADD COLUMN turn_started_at REAL")
    assert inspect(candidate) == ["id", "title", "turn_started_at"]
    assert inspect(original) == ["id", "title"]
else:
    snapshot = volume / "snapshot"
    for file in ("state.db", "profiles/homelab/state.db"):
        assert inspect(snapshot / file) == ["id", "title", "turn_started_at"]
`;
  const runFixture = (stage: string) =>
    execFileSync("python3", ["-c", fixture, volume, stage]);
  runFixture("create");
  rejectRehearsal("homelab/state.db: sessions.turn_started_at is missing");
  runFixture("upgrade");
  expect(rehearsal()).toMatchObject({ status: 0, stderr: "" });
  expect(
    spawnSync(
      "python3",
      [
        path.join(trial, "sqlite-backup.py"),
        "--source",
        volume,
        "--output",
        path.join(volume, "snapshot"),
      ],
      { encoding: "utf-8" }
    )
  ).toMatchObject({ status: 0, stderr: "" });
  runFixture("snapshot");
});
