// @effect-diagnostics asyncFunction:off
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { NodeServices } from "@effect/platform-node";
import { makeProcessFake, makeProcessScript } from "@homelab/process/fake";
import { Process } from "@homelab/process/process";
import { Deferred, Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

import { AgentStateIOLive } from "../agent-state-io.ts";
import {
  decodeInitEnvironment,
  initialiseWorkspace,
} from "../init-workspace.ts";
import { installOpencodeAuth } from "../opencode-auth.ts";

const root = mkdtempSync(path.join(tmpdir(), "t3-workspace-cli-"));
const bin = path.join(root, "bin");
const inhibit = path.join(bin, "systemd-inhibit");
const entrypoint = path.join(bin, "init-workspace");

beforeAll(() => {
  mkdirSync(bin);
  for (const [source, target] of [
    ["inhibit-stub.ts", inhibit],
    ["init-workspace-cli.ts", entrypoint],
  ] as const) {
    const outfile = `${target}-compiled`;
    execFileSync("bun", [
      "build",
      "--compile",
      fileURLToPath(new URL(`../${source}`, import.meta.url)),
      "--outfile",
      outfile,
    ]);
    symlinkSync(outfile, target);
  }
});

afterAll(() => rmSync(root, { force: true, recursive: true }));

it("keeps the executable Git askpass helper out of persistent scratch", async () => {
  const dir = path.join(root, "askpass");
  const home = path.join(dir, "home");
  const scratch = path.join(home, ".t3/scratch");
  const data = path.join(dir, "data");
  mkdirSync(scratch, { recursive: true });
  mkdirSync(data);
  vi.stubEnv("TMPDIR", scratch);
  vi.stubEnv("GIT_ASKPASS", "");
  try {
    await Effect.runPromise(
      decodeInitEnvironment({
        AGENT_STATE_LOCK: path.join(data, ".agent-state.lock"),
        DATA_DIR: data,
        GITHUB_TOKEN: "askpass-fixture",
        HOME: home,
        WORK_RESOURCE_GUARD: "1",
        WORK_RESOURCE_SCOPE: "work",
        WORK_SCRATCH_DIR: scratch,
      }).pipe(
        Effect.flatMap((settings) =>
          initialiseWorkspace(settings, Effect.void)
        ),
        Effect.provide([
          NodeServices.layer,
          AgentStateIOLive,
          makeProcessFake(makeProcessScript()),
        ])
      )
    );
    const helper = process.env.GIT_ASKPASS ?? "";
    expect(path.dirname(path.dirname(helper))).toBe(home);
    expect(statSync(helper).mode % 0o1000).toBe(0o700);
    expect(
      execFileSync(helper, ["Password for fixture:"], { encoding: "utf-8" })
    ).toBe("askpass-fixture\n");
    expect(readdirSync(scratch)).toEqual([]);
  } finally {
    vi.unstubAllEnvs();
  }
});

it("allows Git clone and pull to exceed the default command timeout", async () => {
  const data = path.join(root, "repo-sync-data");
  const home = path.join(root, "repo-sync-home");
  const existing = path.join(data, "repos/existing");
  mkdirSync(home);
  mkdirSync(path.join(existing, ".git"), { recursive: true });
  const script = makeProcessScript();
  const success = {
    command: "git",
    exitCode: 0,
    stderr: "",
    stdout: "",
  } as const;
  script.results.push(success, success);

  const state = await Effect.runPromise(
    decodeInitEnvironment({
      AGENT_STATE_LOCK: path.join(root, "repo-sync-lock"),
      DATA_DIR: data,
      HOME: home,
      WORKSPACE_REPOS:
        "https://example.test/existing.git https://example.test/fresh.git",
    }).pipe(
      Effect.flatMap((settings) => initialiseWorkspace(settings, Effect.void)),
      Effect.provide([
        NodeServices.layer,
        AgentStateIOLive,
        makeProcessFake(script),
      ])
    )
  );

  expect(state.repositoryLines).toEqual([
    "[workspace] updating existing",
    "[workspace] cloning https://example.test/fresh.git",
  ]);
  expect(
    script.calls.map(({ args, timeoutMs }) => ({ args, timeoutMs }))
  ).toEqual([
    { args: ["-C", existing, "pull", "--ff-only"], timeoutMs: 240_000 },
    {
      args: [
        "clone",
        "https://example.test/fresh.git",
        path.join(data, "repos/fresh"),
      ],
      timeoutMs: 240_000,
    },
  ]);
});

it("continues startup when repos exhaust the shared Git sync budget", async () => {
  const data = path.join(root, "repo-budget-data");
  const home = path.join(root, "repo-budget-home");
  const existing = path.join(data, "repos/existing");
  mkdirSync(home);
  mkdirSync(path.join(existing, ".git"), { recursive: true });

  await Effect.runPromise(
    Effect.gen(function* checkSyncBudget() {
      const pulling = yield* Deferred.make<null>();
      const cloning = yield* Deferred.make<null>();
      const calls: string[][] = [];
      const runner = Process.of({
        run: (spec) =>
          Effect.gen(function* runGit() {
            calls.push([...spec.args]);
            if (spec.args[0] === "-C") {
              yield* Deferred.succeed(pulling, null);
              yield* Effect.sleep("3 minutes");
              return { command: "git", exitCode: 0, stderr: "", stdout: "" };
            }
            yield* Deferred.succeed(cloning, null);
            return yield* Effect.never;
          }),
      });
      const settings = yield* decodeInitEnvironment({
        AGENT_STATE_LOCK: path.join(root, "repo-budget-lock"),
        DATA_DIR: data,
        HOME: home,
        WORKSPACE_REPOS:
          "https://example.test/existing.git https://example.test/fresh.git https://example.test/later.git",
      });
      const init = yield* initialiseWorkspace(settings, Effect.void).pipe(
        Effect.provideService(Process, runner),
        Effect.forkChild
      );
      yield* Deferred.await(pulling);
      yield* TestClock.adjust("3 minutes");
      yield* Deferred.await(cloning);
      yield* TestClock.adjust("1 minute");

      const state = yield* Fiber.join(init);
      expect(state.repositoryLines).toEqual([
        "[workspace] WARN: repository sync exceeded the startup budget, continuing with available checkouts",
      ]);
      expect(calls).toEqual([
        ["-C", existing, "pull", "--ff-only"],
        [
          "clone",
          "https://example.test/fresh.git",
          path.join(data, "repos/fresh"),
        ],
      ]);
      expect(existsSync(path.join(existing, ".git"))).toBe(true);
    }).pipe(
      Effect.provide([NodeServices.layer, AgentStateIOLive, TestClock.layer()])
    )
  );
});

it("writes private OpenCode auth that round-trips, and leaves logins alone with no key", async () => {
  const home = path.join(root, "auth-home");
  const dir = path.join(home, ".local/share/opencode");
  const file = path.join(dir, "auth.json");
  const install = (key?: string) =>
    Effect.runPromise(
      installOpencodeAuth({ home, key }).pipe(
        Effect.provide(NodeServices.layer)
      )
    );

  await install("");
  expect(existsSync(dir)).toBe(false);
  const key = 'sk-fixture-"\\\n';
  await install(key);
  expect(JSON.parse(readFileSync(file, "utf-8"))).toEqual({
    opencode: { key, type: "api" },
  });
  expect(statSync(file).mode % 0o1000).toBe(0o600);
  const previous = '{"someone":{"type":"oauth"}}\n';
  writeFileSync(file, previous);
  await install();
  expect(readFileSync(file, "utf-8")).toBe(previous);
});

it("runs the inhibit command with inherited output and exit status", async () => {
  const child = spawn(inhibit, [
    "--what=sleep",
    "--why=keep-awake",
    "--",
    "/bin/sh",
    "-c",
    "echo ok; exit 42",
  ]);
  let output = "";
  child.stdout.on("data", (chunk: Buffer) => {
    output += chunk.toString();
  });
  expect(await once(child, "close")).toEqual([42, null]);
  expect(output).toBe("ok\n");
});

it.each([
  { args: [] },
  { args: ["--who", "not-a-command"] },
  { args: ["--", "/bin/sh", "-c", "exit 127"] },
])("holds the inhibit until signaled ($args)", async ({ args }) => {
  const child = spawn(inhibit, args, { stdio: "ignore" });
  const closed = once(child, "close");
  try {
    await new Promise((resolve) => {
      setTimeout(resolve, 400);
    });
    expect(child.exitCode).toBeNull();
    expect(child.signalCode).toBeNull();
    child.kill("SIGTERM");
    expect(await closed).toEqual([130, null]);
  } finally {
    child.kill("SIGKILL");
  }
});

it.each([143, 42])(
  "saves workspace state and preserves entrypoint status %i",
  async (exitCode) => {
    const dir = path.join(root, `server-${exitCode}`);
    const home = path.join(dir, "home");
    const data = path.join(dir, "data");
    const lock = path.join(dir, "lock");
    const ready = path.join(dir, "ready");
    const file = path.join(home, ".claude/shutdown");
    const saved = path.join(data, "agent-state/.claude/shutdown");
    mkdirSync(path.dirname(file), { recursive: true });
    mkdirSync(path.dirname(saved), { recursive: true });
    writeFileSync(path.join(path.dirname(saved), "resume"), "previous session");
    mkdirSync(path.join(home, ".t3/userdata"), { recursive: true });
    mkdirSync(path.join(data, "repos/test/.git"), { recursive: true });
    const t3 = path.join(bin, "t3");
    writeFileSync(
      t3,
      `#!/usr/bin/env node
const fs = require("node:fs");
if (process.argv[2] === "project") process.exit(0);
if (fs.readFileSync(${JSON.stringify(path.join(path.dirname(file), "resume"))}, "utf-8") !== "previous session") process.exit(1);
fs.writeFileSync(${JSON.stringify(file)}, "before TERM");
if (${exitCode} === 42) process.exit(42);
process.on("SIGTERM", () => {
  const previous = fs.readFileSync(${JSON.stringify(saved)}, "utf-8");
  fs.writeFileSync(${JSON.stringify(file)}, previous + " after TERM");
  process.exit(0);
});
fs.writeFileSync(${JSON.stringify(ready)}, "");
setInterval(() => {}, 1000);
`,
      { mode: 0o755 }
    );

    const child = spawn(entrypoint, [], {
      env: {
        AGENT_STATE_LOCK: lock,
        DATA_DIR: data,
        HOME: home,
        PATH: `${bin}:${process.env.PATH}`,
      },
      stdio: ["ignore", "ignore", "inherit"],
    });
    const closed = once(child, "close");
    try {
      if (exitCode === 143) {
        await expect.poll(() => existsSync(ready)).toBe(true);
        child.kill("SIGTERM");
      }
      expect(await closed).toEqual([exitCode, null]);
      expect(readFileSync(saved, "utf-8")).toBe(
        exitCode === 143 ? "before TERM after TERM" : "before TERM"
      );
      expect(existsSync(lock)).toBe(false);
      expect(
        JSON.parse(
          readFileSync(path.join(home, ".t3/userdata/settings.json"), "utf-8")
        )
      ).toEqual({
        providers: { opencode: { enabled: true } },
      });
      expect(
        JSON.parse(readFileSync(path.join(home, ".claude.json"), "utf-8"))
      ).toEqual({
        projects: {
          [path.join(data, "repos/test")]: { hasTrustDialogAccepted: true },
        },
      });
    } finally {
      child.kill("SIGKILL");
    }
  }
);

it("reports only bounded aggregate bytes through the compiled work entrypoint", () => {
  const home = path.join(root, "diagnostics");
  const scratch = path.join(home, ".t3/scratch");
  const run = (scope: string) =>
    execFileSync(entrypoint, ["--work-storage-diagnostics"], {
      encoding: "utf-8",
      env: {
        ...process.env,
        HOME: home,
        WORK_RESOURCE_GUARD: "1",
        WORK_RESOURCE_SCOPE: scope,
        WORK_SCRATCH_DIR: scratch,
      },
    });
  expect(run("work")).toBe(
    "[t3code] sampled disk bytes: temp=0 caches=0 mirroredAgentState=0 logs=0 unknown=0\n"
  );
  mkdirSync(scratch, { recursive: true });
  for (let i = 0; i < 140; i += 1) {
    writeFileSync(path.join(scratch, `fixture-private-${i}`), "sample");
  }
  const state = path.join(home, ".claude");
  mkdirSync(path.join(state, "logs"), { recursive: true });
  writeFileSync(path.join(state, "logs", "private-logs"), "sample");
  writeFileSync(path.join(state, "private-home-state"), "sample");
  symlinkSync(scratch, path.join(home, ".cache"));
  const deep = path.join(home, ".bun/a/b/c/d/e/f");
  mkdirSync(deep, { recursive: true });
  writeFileSync(path.join(deep, "private-deep"), "sample");
  const bytes = statSync(path.join(scratch, "fixture-private-0")).blocks * 512;
  const stateBytes =
    statSync(path.join(state, "private-home-state")).blocks * 512;
  const logBytes =
    statSync(path.join(state, "logs", "private-logs")).blocks * 512;
  expect(run("work")).toBe(
    `[t3code] sampled disk bytes: temp=${bytes * 127} caches=0 mirroredAgentState=${stateBytes} logs=${logBytes} unknown=0\n`
  );
  expect(run("personal")).toBe("");
});
