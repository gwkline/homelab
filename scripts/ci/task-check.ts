import path from "node:path";

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Console, Effect, FileSystem, Schema } from "effect";

import { isMain, runCommand, setExitCode } from "./gate-cli.ts";

const root = path.join(import.meta.dirname, "../..");
const tasks = Schema.fromJsonString(
  Schema.Array(Schema.Struct({ id: Schema.String, owns: Schema.String }))
);

const nonEmpty = (line: string) => line !== "";

export const touchedPaths = (diff: string, status: string): string[] => [
  ...new Set([
    ...diff
      .split("\n")
      .map((line) => line.trim())
      .filter(nonEmpty),
    ...status
      .split("\n")
      .map((line) => line.slice(3).trim())
      .filter(nonEmpty),
  ]),
];

export const ownsPath = (file: string, owns: string): boolean => {
  for (const pattern of owns.split(" ")) {
    if (pattern === "(none)" || pattern === "(read-only)") {
      continue;
    }
    const patternParts = pattern.split("/");
    const fileParts = file.split("/");
    let ok = true;
    for (const [i, part] of patternParts.entries()) {
      if (part === "**") {
        return true;
      }
      if (fileParts[i] !== part && part !== "*") {
        ok = false;
        break;
      }
    }
    if (ok && patternParts.length <= fileParts.length) {
      return true;
    }
  }
  return false;
};

const oxfmtHandles = /\.(?:m?[jt]sx?|json|css|md)$/u;

const findWorkspaces = Effect.fnUntraced(function* findWorkspaces(
  cwd: string,
  touched: readonly string[]
) {
  const fs = yield* FileSystem.FileSystem;
  const workspaces = new Set<string>();
  for (const file of touched) {
    if (file.startsWith("docs/") || file.startsWith("scripts/")) {
      continue;
    }
    const [first, second] = file.split("/");
    const workspace = `${first}/${second}`;
    if (yield* fs.exists(path.join(cwd, workspace, "package.json"))) {
      workspaces.add(workspace);
    }
  }
  return [...workspaces];
});

export const checkTask = Effect.fnUntraced(function* checkTask(
  cwd: string,
  taskId: string | undefined
) {
  const fs = yield* FileSystem.FileSystem;
  const allTasks = yield* Schema.decodeEffect(tasks)(
    yield* fs.readFileString(path.join(cwd, "swarm/tasks.json"))
  );
  if (taskId === undefined) {
    yield* Console.error("usage: node scripts/ci/task-check.ts <task-id>");
    return 2;
  }
  const task = allTasks.find((candidate) => candidate.id === taskId);
  if (task === undefined) {
    yield* Console.error(`task-check: unknown task ${taskId}`);
    return 2;
  }

  const run = (command: string, args: string[]) =>
    runCommand(command, args, { cwd });
  const fork = (yield* run("git", [
    "merge-base",
    "HEAD",
    "origin/effect-v4-rebuild",
  ])).trim();
  const diff = yield* run("git", [
    "diff",
    "--name-only",
    "--diff-filter=ACMRT",
    fork,
  ]);
  const status = yield* run("git", ["status", "--porcelain"]);
  const touched = touchedPaths(diff, status);
  const failures: string[] = [];

  const outside = touched.filter((file) => !ownsPath(file, task.owns));
  if (outside.length > 0) {
    failures.push(
      `files changed outside ${taskId}'s owns:\n    ${outside.join("\n    ")}`
    );
  }

  if (touched.length > 0) {
    const formattable = touched.filter((file) => oxfmtHandles.test(file));
    if (formattable.length > 0) {
      const format = yield* Effect.result(
        run("npx", ["oxfmt", "--check", ...formattable])
      );
      if (format._tag === "Failure") {
        failures.push("oxfmt: formatting issues in the task's files");
      }
    }
    const lint = yield* run("npx", ["ultracite", "check"]).pipe(
      Effect.andThen(run("node", [path.join(cwd, "scripts/ci/ts-slop.ts")])),
      Effect.result
    );
    if (lint._tag === "Failure") {
      const stdout = "stdout" in lint.failure ? lint.failure.stdout : "";
      failures.push(`lint gates: ${stdout.trim()}`);
    }
  }

  const workspaces = yield* findWorkspaces(cwd, touched);
  for (const workspace of workspaces) {
    const prefix = ["--prefix", path.join(cwd, workspace), "run"];
    const typecheck = yield* Effect.result(
      run("npm", [...prefix, "typecheck"])
    );
    if (typecheck._tag === "Failure") {
      failures.push(`typecheck: failing in ${workspace}`);
    }
    const tests = yield* Effect.result(run("npm", [...prefix, "test"]));
    if (tests._tag === "Failure") {
      failures.push(`tests: failing in ${workspace}`);
    }
  }

  if (failures.length > 0) {
    yield* Console.error(`task-check: ${taskId} FAILS`);
    for (const failure of failures) {
      yield* Console.error(`  ${failure}`);
    }
    return 1;
  }
  yield* Console.log(
    `task-check: ${taskId} passes (${touched.length} files, ${workspaces.length} workspace(s))`
  );
  return 0;
});

if (isMain(import.meta.url)) {
  NodeRuntime.runMain(
    checkTask(root, process.argv[2]).pipe(
      Effect.flatMap(setExitCode),
      Effect.provide(NodeServices.layer)
    )
  );
}
