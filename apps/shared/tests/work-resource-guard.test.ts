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
