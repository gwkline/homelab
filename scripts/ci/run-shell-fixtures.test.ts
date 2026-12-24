import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";

import { NodeServices } from "@effect/platform-node";
import { Effect, Exit, FileSystem, Layer } from "effect";

import {
  discoverShellFixtures,
  PRIORITIZED_SHELL_FIXTURES,
  resolveConcurrency,
  runShellFixtures,
  ShellFixtureRunner,
} from "./run-shell-fixtures.ts";

const withTempRepo = <A, E, R>(
  files: readonly string[],
  use: (root: string) => Effect.Effect<A, E, R>
) =>
  Effect.scoped(
    Effect.gen(function* setupTempRepo() {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({
        prefix: "shell-fixtures-test-",
      });
      for (const rel of files) {
        const full = path.join(root, rel);
        yield* fs.makeDirectory(path.dirname(full), { recursive: true });
        yield* fs.writeFileString(full, "#!/bin/sh\necho ok\n");
      }
      return yield* use(root);
    })
  );

test("resolveConcurrency parses positive integer overrides and falls back safely", () => {
  assert.equal(resolveConcurrency("6", 2), 6);
  assert.equal(resolveConcurrency(" 3 ", 8), 3);
  assert.equal(resolveConcurrency("0", 4), 4);
  assert.equal(resolveConcurrency("-2", 4), 4);
  assert.equal(resolveConcurrency("abc", 4), 4);
  assert.equal(resolveConcurrency(undefined, 8), 8);
  assert.equal(resolveConcurrency(undefined, 0), 4);
});

test("discoverShellFixtures orders prioritized fixtures first without duplicates", () =>
  Effect.runPromise(
    withTempRepo(
      [
        "apps/alpha/tests/z.test.sh",
        "apps/alpha/tests/a.test.sh",
        "apps/alpha/tests/helper.sh",
        "apps/factory/worker/tests/entrypoint.test.sh",
        "apps/factory/worker/tests/brief.test.sh",
        "apps/shared/tests/work-resource-guard.test.sh",
        "deploy/example/tests/smoke.test.sh",
      ],
      (root) =>
        Effect.gen(function* verifyDiscovery() {
          const found = yield* discoverShellFixtures(root);
          assert.deepEqual(found, [
            "apps/factory/worker/tests/entrypoint.test.sh",
            "apps/shared/tests/work-resource-guard.test.sh",
            "apps/alpha/tests/a.test.sh",
            "apps/alpha/tests/z.test.sh",
            "apps/factory/worker/tests/brief.test.sh",
            "deploy/example/tests/smoke.test.sh",
          ]);
          assert.ok(PRIORITIZED_SHELL_FIXTURES.includes(found[0] ?? ""));
        })
    ).pipe(Effect.provide(NodeServices.layer))
  ));

test("runShellFixtures runs explicit args in parallel and fails when any test exits non-zero", () =>
  Effect.runPromise(
    Effect.gen(function* verifyRun() {
      const executed: string[] = [];
      const fakeRunner = Layer.succeed(ShellFixtureRunner, {
        runTest: (testPath) =>
          Effect.sync(() => {
            executed.push(testPath);
            return testPath.includes("fail")
              ? { exitCode: 2, output: "boom\n" }
              : { exitCode: 0, output: "pass\n" };
          }),
      });
      const layer = Layer.mergeAll(NodeServices.layer, fakeRunner);

      const okExit = yield* Effect.exit(
        runShellFixtures({
          args: ["a.test.sh", "b.test.sh"],
          env: { SHELL_FIXTURE_JOBS: "2" },
        }).pipe(Effect.provide(layer))
      );
      assert.ok(Exit.isSuccess(okExit));
      assert.deepEqual(executed, ["a.test.sh", "b.test.sh"]);

      const failExit = yield* Effect.exit(
        runShellFixtures({
          args: ["a.test.sh", "fail.test.sh"],
          env: { SHELL_FIXTURE_JOBS: "2" },
        }).pipe(Effect.provide(layer))
      );
      assert.ok(Exit.isFailure(failExit));
    })
  ));

test("runShellFixtures fails when no tests are discovered", () =>
  Effect.runPromise(
    withTempRepo([], (root) =>
      Effect.gen(function* verifyEmpty() {
        const fakeRunner = Layer.succeed(ShellFixtureRunner, {
          runTest: () => Effect.succeed({ exitCode: 0, output: "" }),
        });
        const exit = yield* Effect.exit(
          runShellFixtures({
            args: [],
            env: {},
            root,
          }).pipe(
            Effect.provide(Layer.mergeAll(NodeServices.layer, fakeRunner))
          )
        );
        assert.ok(Exit.isFailure(exit));
      })
    ).pipe(Effect.provide(NodeServices.layer))
  ));
