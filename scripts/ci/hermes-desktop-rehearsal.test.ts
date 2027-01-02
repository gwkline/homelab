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
const codexAuth = (token: string) => ({
  active_provider: "openai-codex",
  providers: { "openai-codex": { tokens: { access_token: token } } },
  version: 1,
});
const defaultAuth = codexAuth("synthetic-default");
const homelabAuth = codexAuth("synthetic-homelab");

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
  write(path.join(state, "config.yaml"), {
    ...config,
    webapp: { public_url: "https://hermes-desktop.example.test" },
  });
  expect(rehearsal()).toMatchObject({ status: 0, stderr: "" });
});

it("rejects an extra profile that could bypass rehearsal checks", () => {
  mkdirSync(path.join(state, "profiles", "extra"));
  rejectRehearsal("profiles: only the homelab profile is allowed");
});

it("rejects a default-profile MCP token store", () => {
  mkdirSync(path.join(state, "mcp-tokens"));
  rejectRehearsal("default: mcp-tokens credential stores are not allowed");
});

it("rejects a nested homelab MCP token file", () => {
  const nested = path.join(homelab, "nested");
  mkdirSync(nested);
  writeFileSync(path.join(nested, "mcp-tokens"), "synthetic");
  rejectRehearsal("homelab: mcp-tokens credential stores are not allowed");
});

it("rejects a homelab MCP token symlink even when its target is absent", () => {
  symlinkSync("missing", path.join(homelab, "mcp-tokens"));
  rejectRehearsal("homelab: mcp-tokens credential stores are not allowed");
});

it("allows distinct profile auth stores and paused jobs in either job store", () => {
  write(path.join(homelab, "auth.json"), homelabAuth);
  mkdirSync(path.join(homelab, "cron"));
  write(path.join(homelab, "cron", "jobs.json"), {
    jobs: [{ enabled: false, state: "paused" }],
  });
  write(path.join(state, "jobs.json"), [
    { enabled: false, status: "disabled" },
    { enabled: false },
  ]);
  expect(rehearsal()).toMatchObject({ status: 0, stderr: "" });
});

it.each(["", "/"])(
  "allows the official Codex model endpoint (%j)",
  (suffix) => {
    write(path.join(homelab, "config.yaml"), {
      model: {
        base_url: `https://chatgpt.com/backend-api/codex${suffix}`,
        ...config.model,
      },
    });
    expect(rehearsal()).toMatchObject({ status: 0, stderr: "" });
  }
);

it("allows KittenTTS as the local speech provider", () => {
  write(path.join(homelab, "config.yaml"), {
    ...config,
    tts: { provider: "kittentts" },
  });
  expect(rehearsal()).toMatchObject({ status: 0, stderr: "" });
});

it("allows the approval transport to fail closed with deny", () => {
  write(path.join(homelab, "config.yaml"), {
    ...config,
    security: { approval: { transport_fallback: "deny" } },
  });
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
    { ...config, security: { approval: { transport_fallback: "allow" } } },
    "fallback providers and models are not allowed",
  ],
  [
    { ...config, security: { transport_fallback: "deny" } },
    "fallback providers and models are not allowed",
  ],
  [
    {
      ...config,
      model_fallback: { model: "openai/gpt-4o", provider: "openrouter" },
    },
    "fallback providers and models are not allowed",
  ],
  [
    {
      ...config,
      auxiliary: {
        vision: { model: "anthropic/claude-sonnet-4", provider: "openrouter" },
      },
    },
    "provider must be openai-codex",
  ],
  [
    {
      ...config,
      compression: { model: "claude-haiku-4", provider: "anthropic" },
    },
    "provider must be openai-codex",
  ],
  [
    { ...config, auxiliary: { vision_provider: "openrouter" } },
    "provider must be openai-codex",
  ],
  [{ ...config, tts: { provider: "openai" } }, "provider must be openai-codex"],
  [
    { ...config, tts: { provider: "elevenlabs" } },
    "provider must be openai-codex",
  ],
  [
    { ...config, auxiliary: { tts: { provider: "kittentts" } } },
    "provider must be openai-codex",
  ],
  [
    { model: { ...config.model, base_url: "https://openrouter.ai/api/v1" } },
    "model endpoint overrides are not allowed",
  ],
  [
    { model: { ...config.model, base_url: "https://api.openai.com/v1" } },
    "model endpoint overrides are not allowed",
  ],
  [
    {
      model: {
        ...config.model,
        base_url: "https://chatgpt.com/backend-api/codex?fixture",
      },
    },
    "model endpoint overrides are not allowed",
  ],
  [
    {
      ...config,
      auxiliary: { vision: { api_base: "https://models.example.test" } },
    },
    "model endpoint overrides are not allowed",
  ],
  [
    { ...config, tool: { endpoints: ["https://API.ANTHROPIC.COM/v1"] } },
    "paid provider endpoints are not allowed",
  ],
  [
    { model: { ...config.model, api_key: "synthetic" } },
    "paid provider API key fields are not allowed",
  ],
  ...[
    "/Users/fixture",
    "/opt/homebrew/bin",
    "/Applications/Fixture.app",
    "~/Library/fixture",
    "/Library/fixture",
    "/Volumes/fixture",
  ].map(
    (cwd) =>
      [{ ...config, terminal: { cwd } }, "macOS paths are not allowed"] as const
  ),
  ...[
    "launchctl list",
    "osascript -e fixture",
    "/usr/bin/pbcopy",
    "pbpaste",
    "security find-generic-password -s fixture",
  ].map(
    (command) =>
      [
        { ...config, terminal: { command } },
        "macOS tools are not allowed",
      ] as const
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

it.each([JSON.stringify(defaultAuth), JSON.stringify(defaultAuth, null, 2)])(
  "rejects identical auth content regardless of serialization",
  (copy) => {
    writeFileSync(path.join(homelab, "auth.json"), copy);
    rejectRehearsal(
      "default and homelab auth.json must have distinct contents"
    );
  }
);
const goEntry = {
  base_url: "https://opencode.ai/zen/go/v1",
  source: "env:OPENCODE_GO_API_KEY",
};
const goPool = { "opencode-go": [goEntry] };

it("accepts the Go environment entry alongside Codex and with named-profile fallback", () => {
  write(path.join(state, "auth.json"), {
    ...defaultAuth,
    credential_pool: goPool,
  });
  write(path.join(homelab, "auth.json"), { credential_pool: goPool });
  expect(rehearsal()).toMatchObject({ status: 0, stderr: "" });
  write(path.join(state, "auth.json"), { credential_pool: goPool });
  rejectRehearsal("default/auth.json: expected openai-codex auth");
});

it.each([
  { source: "manual" },
  { source: "env:OTHER_KEY" },
  { api_key: "fixture" },
  { access_token: "fixture" },
  { refresh_token: "fixture" },
  { base_url: "https://other.example.test/v1" },
])(
  "rejects an unsafe Go credential even alongside a valid entry: %j",
  (override) => {
    write(path.join(homelab, "auth.json"), {
      credential_pool: {
        "opencode-go": [goEntry, { ...goEntry, ...override }],
      },
    });
    rejectRehearsal(
      "homelab/auth.json: opencode-go must come only from its environment key"
    );
  }
);

it("does not exempt OpenRouter in a mixed Go pool", () => {
  write(path.join(state, "auth.json"), {
    ...defaultAuth,
    credential_pool: { ...goPool, openrouter: [goEntry] },
  });
  rejectRehearsal(
    "default/auth.json: auth credential pool must contain only openai-codex"
  );
});

it("allows Codex credential-pool auth with an empty providers map", () => {
  write(path.join(state, "auth.json"), {
    credential_pool: { "openai-codex": [{ id: "fixture" }] },
    providers: {},
  });
  expect(rehearsal()).toMatchObject({ status: 0, stderr: "" });
});

it.each([
  ["{}", "expected a non-empty auth object"],
  ["{broken", "invalid JSON"],
  [JSON.stringify({ version: 1 }), "expected openai-codex auth"],
  [
    JSON.stringify({ ...homelabAuth, nested: [{ openai_api_key: "fixture" }] }),
    "paid provider API key fields are not allowed",
  ],
  [
    JSON.stringify({
      active_provider: "openrouter",
      providers: { openrouter: { api_key: "fixture" } },
    }),
    "provider must be openai-codex",
  ],
  [
    JSON.stringify({
      ...homelabAuth,
      providers: { ...homelabAuth.providers, openrouter: { token: "fixture" } },
    }),
    "auth providers must contain only openai-codex",
  ],
  [
    JSON.stringify({ ...homelabAuth, providers: {} }),
    "auth providers must contain only openai-codex",
  ],
  [
    JSON.stringify({ providers: {} }),
    "auth providers must contain only openai-codex",
  ],
  [
    JSON.stringify({
      credential_pool: { "openai-codex": [{ id: "fixture" }] },
      providers: { openrouter: {} },
    }),
    "auth providers must contain only openai-codex",
  ],
  [
    JSON.stringify({
      credential_pool: {
        "openai-codex": [{ id: "fixture" }],
        openrouter: [{ api_key: "«redacted:sk-…»" }],
      },
      providers: {},
    }),
    "auth credential pool must contain only openai-codex",
  ],
  [
    JSON.stringify({
      credential_pool: { openrouter: [{ api_key: "«redacted:sk-…»" }] },
      providers: {},
    }),
    "auth credential pool must contain only openai-codex",
  ],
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
  { status: "paused" },
  { state: "paused" },
  { disabled: true },
  { paused: true },
  { active: false },
])("rejects implicit enablement despite inactive cron metadata (%j)", (job) => {
  mkdirSync(path.join(homelab, "cron"));
  write(path.join(homelab, "cron", "jobs.json"), { jobs: [job] });
  rejectRehearsal(
    "homelab/cron/jobs.json: cron jobs must be explicitly paused or disabled"
  );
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
