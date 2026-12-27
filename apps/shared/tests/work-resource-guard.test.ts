import path from "node:path";
import { fileURLToPath } from "node:url";

import { NodeServices } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, FileSystem } from "effect";
import { ChildProcess } from "effect/process";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";
import { expect } from "vitest";

import { runFixtureCommand } from "../test-fixture-process.ts";

const repo = fileURLToPath(new URL("../../../", import.meta.url));
const builder = "tools/resource-guard/build.ts";

it.live(
  "the built resource guard and build shims pass their runtime fixtures",
  () =>
    Effect.gen(function* resourceGuardFixtures() {
      const fs = yield* FileSystem.FileSystem;
      const spawner = yield* ChildProcessSpawner;
      const runtime = yield* fs.makeTempDirectoryScoped({
        prefix: "work-resource-guard-",
      });
      const run = Effect.fnUntraced(function* run(
        command: string,
        args: readonly string[],
        env?: Record<string, string>
      ) {
        const code = yield* spawner.exitCode(
          ChildProcess.make(command, args, {
            cwd: repo,
            env,
            extendEnv: true,
            forceKillAfter: "2 seconds",
            stderr: "inherit",
            stdout: "inherit",
          })
        );
        expect(code, `${command} ${args.join(" ")}`).toBe(0);
      });

      const prepareRuntime = Effect.all(
        [
          Effect.gen(function* buildLaunchers() {
            yield* run(process.execPath, [builder, runtime]);
            yield* fs.symlink(
              "launch",
              path.join(runtime, "work-resource-guard")
            );
            yield* fs.symlink(
              "launch",
              path.join(runtime, "install-work-build-shims")
            );
          }),
          run("node_modules/.bin/esbuild", [
            "--bundle",
            "--platform=node",
            "--format=esm",
            "--target=node24",
            `--outfile=${path.join(runtime, "probe.mjs")}`,
            "tools/resource-guard/tests/probe-fixture.ts",
          ]),
        ],
        { concurrency: "unbounded" }
      );

      yield* Effect.all(
        [
          Effect.gen(function* checkUsage() {
            const missing = yield* runFixtureCommand(
              process.execPath,
              [builder],
              { cwd: repo }
            );
            expect(missing.code).toBe(2);
            expect(missing.output).toContain(
              `usage: node ${builder} OUTPUT_DIR`
            );
          }),
          run("node_modules/.bin/tsc", [
            "-p",
            "tools/resource-guard/tsconfig.json",
          ]),
          prepareRuntime.pipe(
            Effect.andThen(
              Effect.all(
                [
                  Effect.gen(function* refuseInvalidScratch() {
                    const scratch = path.join(runtime, "fixture-private");
                    const refused = yield* runFixtureCommand(
                      path.join(runtime, "work-resource-guard"),
                      ["run", "--", "echo", "unexpected-child"],
                      {
                        env: {
                          WORK_GUARD_PATH: runtime,
                          WORK_RESOURCE_GUARD: "1",
                          WORK_RESOURCE_SCOPE: "work",
                          WORK_SCRATCH_DIR: scratch,
                        },
                      }
                    );
                    expect(refused.code).toBe(75);
                    expect(refused.output).toContain(
                      "work scratch unavailable"
                    );
                    expect(refused.output).not.toContain(scratch);
                    expect(refused.output).not.toContain("unexpected-child");
                  }),
                  Effect.gen(function* checkInvalidOutput() {
                    const invalid = yield* runFixtureCommand(
                      process.execPath,
                      [builder, path.join(runtime, "launch")],
                      { cwd: repo }
                    );
                    expect(invalid.code).not.toBe(0);
                  }),
                  run(
                    "node_modules/.bin/vitest",
                    [
                      "run",
                      "--root",
                      "tools",
                      "--maxConcurrency=4",
                      "resource-guard",
                      "build-shims",
                    ],
                    { WORK_GUARD_TEST_RUNTIME: runtime }
                  ),
                ],
                { concurrency: "unbounded" }
              )
            )
          ),
        ],
        { concurrency: "unbounded" }
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  90_000
);

it.live(
  "validates private scratch before a login shell launches a nested tool",
  () =>
    Effect.gen(function* scratchLogin() {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({
        directory: "/dev/shm",
        prefix: "work-scratch-",
      });
      const scratch = path.join(root, "tmp");
      const data = path.join(root, "data");
      const escape = path.join(root, "escape");
      yield* fs.makeDirectory(scratch, { mode: 0o700 });
      yield* fs.makeDirectory(data);
      yield* fs.symlink(root, escape);
      const profile = path.join(
        repo,
        "apps/shared/work-resource-guard-profile.sh"
      );
      const result = yield* runFixtureCommand(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `
        import assert from "node:assert/strict";
        import { spawnSync } from "node:child_process";
        import { chmodSync, readdirSync, statSync } from "node:fs";
        import { Effect } from "effect";
        import { buildEnvironment } from "./tools/resource-guard/config.ts";
        import { validateScratch } from "./tools/resource-guard/scratch.ts";
        const [scratch, data, escape, profile] = process.argv.slice(1);
        const measure = async (target) => ({ blocks: target === scratch ? 1n : 2n, frsize: 4096n });
        const check = (dir, alias = scratch, capacity = measure) =>
          Effect.runPromise(validateScratch(dir, data, alias, capacity));
        await check(scratch);
        assert.deepEqual(readdirSync(scratch), []);
        chmodSync(scratch, 0o2700);
        assert.equal(statSync(scratch).mode % 0o10000, 0o2700);
        await check(scratch);
        await assert.rejects(check(escape + "/tmp"), /work scratch unavailable/);
        await assert.rejects(check(scratch, data), /work scratch unavailable/);
        await assert.rejects(check(scratch, scratch, async () => ({ blocks: 2n, frsize: 4096n })), /work scratch unavailable/);
        for (const mode of [0o755, 0o1700, 0o4700]) {
          chmodSync(scratch, mode);
          await assert.rejects(check(scratch), /work scratch unavailable/);
        }
        chmodSync(scratch, 0o700);

        const provider = [
          'import assert from "node:assert/strict";',
          'import fs from "node:fs";',
          'import net from "node:net";',
          'import path from "node:path";',
          'import cp from "node:child_process";',
          'const tmp = process.argv[1];',
          'for (const key of ["TMPDIR", "TMP", "TEMP"]) assert.equal(process.env[key], tmp);',
          'const explicit = path.join(tmp, "literal");',
          'fs.writeFileSync(explicit, "scratch", { flag: "wx" });',
          'assert.equal(fs.readFileSync(path.join(process.env.TMPDIR, "literal"), "utf8"), "scratch");',
          'const lock = path.join(tmp, "nested.lock");',
          'assert.equal(cp.spawnSync("/usr/bin/flock", ["-n", lock, "/bin/true"]).status, 0);',
          'const server = net.createServer();',
          'server.listen(path.join(tmp, "ipc.sock"), () => server.close());',
        ].join(" ");
        const opts = {
          ...process.env,
          WORK_RESOURCE_GUARD: "1",
          WORK_RESOURCE_SCOPE: "work",
          WORK_SCRATCH_DIR: scratch,
        };
        const start = spawnSync("/bin/sh", [
          "-lc", '. "$1"; exec "$2" --input-type=module -e "$3" "$4"', "login", profile, process.execPath, provider, scratch,
        ], { env: { ...opts, TMPDIR: "/unvalidated" }, encoding: "utf8" });
        assert.equal(start.status, 0, start.stderr);
        assert.equal(buildEnvironment(opts).TMPDIR, scratch);
        for (const env of [{...opts, WORK_RESOURCE_SCOPE: "personal"}, {...opts, WORK_RESOURCE_GUARD: "0"}]) {
          assert.equal(buildEnvironment({ ...env, TMPDIR: "/original" }).TMPDIR, "/original");
          const shell = spawnSync("/bin/sh", [
            "-lc", '. "$1"; test "$TMPDIR" = /original', "login", profile,
          ], { env: { ...env, TMPDIR: "/original" } });
          assert.equal(shell.status, 0);
        }
      `,
          scratch,
          data,
          escape,
          profile,
        ],
        { cwd: repo }
      );
      expect(result.output, result.output).toBe("");
      expect(result.code).toBe(0);
    }).pipe(Effect.provide(NodeServices.layer))
);
