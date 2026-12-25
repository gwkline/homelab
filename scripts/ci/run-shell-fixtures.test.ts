import path from "node:path";

import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import { Effect, Exit, FileSystem, Layer } from "effect";

import {
  discoverShellFixtures,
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

it("resolveConcurrency parses positive integer overrides and falls back safely", () => {
  expect(resolveConcurrency("6", 2)).toBe(6);
  expect(resolveConcurrency(" 3 ", 8)).toBe(3);
  expect(resolveConcurrency("0", 4)).toBe(4);
  expect(resolveConcurrency("-2", 4)).toBe(4);
  expect(resolveConcurrency("abc", 4)).toBe(4);
  expect(resolveConcurrency(undefined, 8)).toBe(8);
  expect(resolveConcurrency(undefined, 0)).toBe(4);
});

it.live(
  "discoverShellFixtures finds shell fixtures in order without duplicates",
  () =>
    withTempRepo(
      [
        "apps/alpha/tests/z.test.sh",
        "apps/alpha/tests/a.test.sh",
        "apps/alpha/tests/helper.sh",
        "apps/factory/worker/tests/brief.test.sh",
        "apps/shared/tests/fixture.test.ts",
        "deploy/example/tests/smoke.test.sh",
      ],
      (root) =>
        Effect.gen(function* verifyDiscovery() {
          const found = yield* discoverShellFixtures(root);
          expect(found).toStrictEqual([
            "apps/alpha/tests/a.test.sh",
            "apps/alpha/tests/z.test.sh",
            "apps/factory/worker/tests/brief.test.sh",
            "deploy/example/tests/smoke.test.sh",
          ]);
        })
    ).pipe(Effect.provide(NodeServices.layer))
);

it.live(
  "runShellFixtures runs explicit args in parallel and fails when any test exits non-zero",
  () =>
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
      expect(Exit.isSuccess(okExit)).toBeTruthy();
      expect(executed).toStrictEqual(["a.test.sh", "b.test.sh"]);

      const failExit = yield* Effect.exit(
        runShellFixtures({
          args: ["a.test.sh", "fail.test.sh"],
          env: { SHELL_FIXTURE_JOBS: "2" },
        }).pipe(Effect.provide(layer))
      );
      expect(Exit.isFailure(failExit)).toBeTruthy();
    })
);

it.live("runShellFixtures is a no-op when no tests are discovered", () =>
  withTempRepo([], (root) =>
    Effect.gen(function* verifyEmpty() {
      const fakeRunner = Layer.succeed(ShellFixtureRunner, {
        runTest: () => Effect.die(new Error("unexpected fixture invocation")),
      });
      const exit = yield* Effect.exit(
        runShellFixtures({
          args: [],
          env: {},
          root,
        }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, fakeRunner)))
      );
      expect(Exit.isSuccess(exit)).toBeTruthy();
    })
  ).pipe(Effect.provide(NodeServices.layer))
);
