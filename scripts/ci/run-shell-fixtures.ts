import { realpathSync } from "node:fs";
import { availableParallelism } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import {
  Console,
  Context,
  Data,
  Effect,
  FileSystem,
  Layer,
  Stream,
} from "effect";
import { ChildProcess } from "effect/process";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));

export const PRIORITIZED_SHELL_FIXTURES: readonly string[] = [
  "apps/factory/worker/tests/entrypoint.test.sh",
  "apps/shared/tests/work-resource-guard.test.sh",
  "apps/t3code/tests/agent-state.test.sh",
  "apps/photos/tests/reports.test.sh",
  "apps/factory/orchestrator/tests/knowledge-context.test.sh",
];

const DISCOVERY_PARENT_DIRS = ["apps", "apps/factory", "deploy"] as const;

export interface FixtureRunResult {
  readonly exitCode: number;
  readonly output: string;
}

export class ShellFixturesFailure extends Data.TaggedError(
  "ShellFixturesFailure"
)<{
  readonly code: number;
  readonly message: string;
}> {}

export interface ShellFixtureRunnerService {
  readonly runTest: (
    testPath: string,
    root: string
  ) => Effect.Effect<FixtureRunResult>;
}

export const ShellFixtureRunner = Context.Service<ShellFixtureRunnerService>(
  "homelab/ShellFixtureRunner"
);

export const ShellFixtureRunnerLive = Layer.effect(
  ShellFixtureRunner,
  Effect.gen(function* makeRunner() {
    const spawner = yield* ChildProcessSpawner;
    return ShellFixtureRunner.of({
      runTest: (testPath, root) =>
        Effect.scoped(
          Effect.gen(function* runOne() {
            const command = ChildProcess.make("sh", [testPath], {
              cwd: root,
              forceKillAfter: "2 seconds",
              stderr: "pipe",
              stdout: "pipe",
            });
            const handle = yield* spawner.spawn(command);
            return yield* Effect.all(
              {
                exitCode: handle.exitCode,
                output: handle.all.pipe(Stream.decodeText(), Stream.mkString),
              },
              { concurrency: "unbounded" }
            );
          })
        ).pipe(
          Effect.orElseSucceed(() => ({
            exitCode: 1,
            output: `failed to spawn sh ${testPath}\n`,
          }))
        ),
    });
  })
);

export const resolveConcurrency = (
  rawJobs: string | undefined,
  fallback = availableParallelism()
): number => {
  if (rawJobs !== undefined && /^[1-9]\d*$/u.test(rawJobs.trim())) {
    return Math.trunc(Number(rawJobs.trim()));
  }
  return Math.max(1, fallback || 4);
};

const readDirSafe = (
  fs: FileSystem.FileSystem,
  dirPath: string
): Effect.Effect<readonly string[]> =>
  fs.readDirectory(dirPath).pipe(Effect.orElseSucceed(() => [] as string[]));

const isFileSafe = (
  fs: FileSystem.FileSystem,
  filePath: string
): Effect.Effect<boolean> =>
  fs.stat(filePath).pipe(
    Effect.map((info) => info.type === "File"),
    Effect.orElseSucceed(() => false)
  );

const isDirSafe = (
  fs: FileSystem.FileSystem,
  dirPath: string
): Effect.Effect<boolean> =>
  fs.stat(dirPath).pipe(
    Effect.map((info) => info.type === "Directory"),
    Effect.orElseSucceed(() => false)
  );

const compareAscii = (a: string, b: string): number => {
  if (a < b) {
    return -1;
  }
  if (a > b) {
    return 1;
  }
  return 0;
};

export const discoverShellFixtures = Effect.fn("discoverShellFixtures")(
  function* discoverShellFixtures(root: string) {
    const fs = yield* FileSystem.FileSystem;
    const tests: string[] = [];
    const seen = new Set<string>();

    for (const prioritized of PRIORITIZED_SHELL_FIXTURES) {
      if (yield* isFileSafe(fs, path.join(root, prioritized))) {
        tests.push(prioritized);
        seen.add(prioritized);
      }
    }

    for (const parent of DISCOVERY_PARENT_DIRS) {
      const parentAbs = path.join(root, parent);
      const children = (yield* readDirSafe(fs, parentAbs)).toSorted(
        compareAscii
      );
      for (const child of children) {
        const testsDirRel = `${parent}/${child}/tests`;
        const testsDirAbs = path.join(root, testsDirRel);
        if (!(yield* isDirSafe(fs, testsDirAbs))) {
          continue;
        }
        const entries = (yield* readDirSafe(fs, testsDirAbs))
          .filter((name) => name.endsWith(".test.sh"))
          .toSorted(compareAscii);
        for (const entry of entries) {
          const rel = `${testsDirRel}/${entry}`;
          if (!seen.has(rel) && (yield* isFileSafe(fs, path.join(root, rel)))) {
            tests.push(rel);
            seen.add(rel);
          }
        }
      }
    }

    return tests;
  }
);

export interface RunShellFixturesOptions {
  readonly args: readonly string[];
  readonly env: NodeJS.ProcessEnv;
  readonly root?: string;
}

export const runShellFixtures = Effect.fn("runShellFixtures")(
  function* runShellFixtures(options: RunShellFixturesOptions) {
    const root = options.root ?? REPO_ROOT;
    const tests =
      options.args.length > 0
        ? [...options.args]
        : yield* discoverShellFixtures(root);

    if (tests.length === 0) {
      yield* Console.error("no shell fixture tests found");
      return yield* new ShellFixturesFailure({
        code: 1,
        message: "no shell fixture tests found",
      });
    }

    const jobs = resolveConcurrency(options.env.SHELL_FIXTURE_JOBS);
    const runner = yield* ShellFixtureRunner;

    const results = yield* Effect.forEach(
      tests,
      (testPath) =>
        runner
          .runTest(testPath, root)
          .pipe(Effect.map((result) => ({ ...result, testPath }))),
      { concurrency: jobs }
    );

    let failed = false;
    for (const result of results) {
      yield* Console.log(`==> ${result.testPath}`);
      if (result.output.length > 0) {
        const trimmed = result.output.endsWith("\n")
          ? result.output.slice(0, -1)
          : result.output;
        yield* Console.log(trimmed);
      }
      if (result.exitCode !== 0) {
        yield* Console.error(
          `FAIL: ${result.testPath} (exit ${result.exitCode})`
        );
        failed = true;
      }
    }

    if (failed) {
      return yield* new ShellFixturesFailure({
        code: 1,
        message: "one or more shell fixture tests failed",
      });
    }
  }
);

const isMain = (): boolean => {
  const [, entry] = process.argv;
  if (!entry) {
    return false;
  }
  return pathToFileURL(realpathSync(entry)).href === import.meta.url;
};

if (isMain()) {
  const layer = Layer.mergeAll(
    NodeServices.layer,
    ShellFixtureRunnerLive.pipe(Layer.provide(NodeServices.layer))
  );
  NodeRuntime.runMain(
    runShellFixtures({
      args: process.argv.slice(2),
      env: process.env,
    }).pipe(
      Effect.provide(layer),
      Effect.matchEffect({
        onFailure: (error) =>
          Effect.sync(() => {
            process.exitCode = error.code;
          }),
        onSuccess: () => Effect.void,
      })
    )
  );
}
