import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import path from "node:path";
import { test } from "node:test";

import { NodeServices } from "@effect/platform-node";
import { Effect, FileSystem, Option } from "effect";

import { runSmokeTest } from "../smoke-test.ts";

const skill = Buffer.from("# Fixture skill");
const validSha = createHash("sha256").update(skill).digest("hex");
const env = { FACTORY_SKILLS_DIR: "/fixture/skills", PATH: "/fixture/bin" };
const configFile = ".config/opencode/opencode.jsonc";

const fixture = (
  options: {
    config?: string;
    missing?: string;
    pidEnv?: string;
    privilegedFiles?: string;
    sha?: string;
    uid?: number;
  } = {}
) => {
  let home: string | undefined;
  const calls: string[] = [];
  const run = Effect.gen(function* runWorkerSmokeFixture() {
    const fs = yield* FileSystem.FileSystem;
    const info = yield* fs.stat(import.meta.filename);
    const testFs = FileSystem.makeNoop({
      makeTempDirectoryScoped: fs.makeTempDirectoryScoped,
      readFile: (file) =>
        file === "/fixture/skills/check/SKILL.md"
          ? Effect.succeed(skill)
          : fs.readFile(file),
      readFileString: (file) => {
        if (file === "/fixture/skills/manifest.json") {
          return Effect.succeed(
            JSON.stringify({
              content_sha256: options.sha ?? validSha,
              name: "check",
              pinned: true,
              version: "1",
            })
          );
        }
        if (file === "/proc/1/environ") {
          return Effect.succeed(options.pidEnv ?? "PATH=/fixture/bin\0");
        }
        return fs.readFileString(file);
      },
      stat: () => Effect.succeed({ ...info, uid: Option.some(0) }),
    });
    const deps: Parameters<typeof runSmokeTest>[1] = {
      executable: (file) =>
        Effect.succeed(
          ![options.missing, "podman", "newuidmap", "newgidmap"].includes(
            path.basename(file)
          )
        ),
      run: (spec) =>
        Effect.gen(function* runFixtureCommand() {
          calls.push(spec.command);
          if (spec.command === "/usr/local/bin/entrypoint") {
            home = spec.env?.HOME;
            assert.ok(home);
            assert.equal(spec.env?.TASK_DIR, path.join(home, "task"));
            assert.equal(spec.env?.OUT_DIR, path.join(home, "out"));
            assert.equal(spec.env?.WORK_DIR, path.join(home, "work"));
            assert.ok(spec.env?.OPENCODE_AUTH_B64);
            const file = path.join(home, configFile);
            yield* fs
              .makeDirectory(path.dirname(file), { recursive: true })
              .pipe(Effect.orDie);
            yield* fs
              .writeFileString(file, options.config ?? "{}")
              .pipe(Effect.orDie);
            return { exitCode: 1, stderr: "", stdout: "" };
          }
          if (spec.command === "find") {
            assert.deepEqual(spec.args, [
              "/",
              "-xdev",
              "-type",
              "f",
              "-perm",
              "/6000",
            ]);
            return {
              exitCode: 1,
              stderr: "",
              stdout: options.privilegedFiles ?? "",
            };
          }
          const ssh = spec.command === "ssh";
          assert.deepEqual(spec.args, [ssh ? "-V" : "--version"]);
          return { exitCode: 0, stderr: ssh ? "OpenSSH_9.2" : "", stdout: "" };
        }),
      uid: options.uid ?? 1000,
    };
    const result = yield* runSmokeTest(env, deps).pipe(
      Effect.provideService(FileSystem.FileSystem, testFs),
      Effect.exit
    );
    if (home) {
      assert.equal(yield* fs.exists(home), false, "smoke HOME must be removed");
    }
    return yield* result;
  });
  return {
    calls,
    run: () => Effect.runPromise(run.pipe(Effect.provide(NodeServices.layer))),
  };
};

test("worker smoke checks the advertised image and cleans up the fixture HOME", async () => {
  const { calls, run } = fixture();
  await run();
  assert.deepEqual(calls, [
    "git",
    "ssh",
    "node",
    "gh",
    "cargo",
    "python3",
    "codex",
    "claude",
    "opencode",
    "cursor-agent",
    "find",
    "/usr/local/bin/entrypoint",
  ]);
});

test("worker smoke rejects missing tooling, root, and privilege-raising files", async () => {
  const { calls, run } = fixture({ missing: "npm" });
  await assert.rejects(run(), /missing advertised binary: npm/u);
  assert.deepEqual(calls, []);
  await assert.rejects(fixture({ uid: 0 }).run(), /expected 1000/u);
  await assert.rejects(
    fixture({ privilegedFiles: "/example\n" }).run(),
    /setuid\/setgid files present/u
  );
});

test("worker smoke rejects corrupt skills, invalid OpenCode JSON and a PID 1 token", async () => {
  await assert.rejects(
    fixture({ sha: "incorrect" }).run(),
    /pinned sha mismatch/u
  );
  await assert.rejects(
    fixture({ config: "" }).run(),
    /did not write a valid OpenCode config/u
  );
  await assert.rejects(
    fixture({ pidEnv: "PATH=/fixture/bin\0GITHUB_TOKEN=fixture\0" }).run(),
    /GitHub token in PID 1 environment/u
  );
});
