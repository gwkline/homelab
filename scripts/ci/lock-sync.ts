import path from "node:path";

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Console, Effect, FileSystem, Schema } from "effect";
import YAML from "yaml";

import { isMain, setExitCode } from "./gate-cli.ts";

const dependencyFields = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
] as const;
const dependencies = Schema.NullOr(
  Schema.Record(Schema.String, Schema.Unknown)
);
const dependencySets = {
  dependencies: Schema.optional(dependencies),
  devDependencies: Schema.optional(dependencies),
  optionalDependencies: Schema.optional(dependencies),
};
const rootPackage = Schema.fromJsonString(
  Schema.Struct({ workspaces: Schema.Array(Schema.String) })
);
const workspacePackage = Schema.fromJsonString(
  Schema.Struct({ ...dependencySets, exports: Schema.optional(Schema.Unknown) })
);
const lockfile = Schema.Struct({
  workspaces: Schema.Record(Schema.String, Schema.Struct(dependencySets)),
});

const findWorkspaces = Effect.fnUntraced(function* findWorkspaces(
  root: string,
  patterns: readonly string[]
) {
  const fs = yield* FileSystem.FileSystem;
  const workspaces: string[] = [];
  for (const pattern of patterns) {
    const wildcard = pattern.indexOf("*");
    if (wildcard === -1) {
      workspaces.push(pattern);
      continue;
    }
    const dir = pattern.slice(0, wildcard);
    const base = path.join(root, dir);
    if (!(yield* fs.exists(base))) {
      continue;
    }
    for (const entry of yield* fs.readDirectory(base)) {
      const entryPath = path.join(base, entry);
      if (
        (yield* fs.stat(entryPath)).type === "Directory" &&
        (yield* fs.exists(path.join(entryPath, "package.json")))
      ) {
        workspaces.push(dir + entry);
      }
    }
  }
  return workspaces;
});

export const checkLockSync = Effect.fnUntraced(function* checkLockSync(
  root: string
) {
  const fs = yield* FileSystem.FileSystem;
  const manifest = yield* Schema.decodeEffect(rootPackage)(
    yield* fs.readFileString(path.join(root, "package.json"))
  );
  const workspaces = yield* findWorkspaces(root, manifest.workspaces);
  // bun.lock is JSON with trailing commas, which the YAML parser accepts.
  const lock = yield* Schema.decodeUnknownEffect(lockfile)(
    YAML.parse(yield* fs.readFileString(path.join(root, "bun.lock")))
  );
  const failures: string[] = [];
  for (const workspace of workspaces) {
    const pkg = yield* Schema.decodeEffect(workspacePackage)(
      yield* fs.readFileString(path.join(root, workspace, "package.json"))
    );
    const entry = lock.workspaces[workspace];
    if (entry === undefined) {
      failures.push(`${workspace}: no lockfile entry — run bun install`);
      continue;
    }
    for (const [specifier, target] of Object.entries(pkg.exports ?? {})) {
      if (typeof target !== "string") {
        failures.push(
          `${workspace}: export ${specifier} must map to one file path`
        );
        continue;
      }
      if (!(yield* fs.exists(path.join(root, workspace, target)))) {
        failures.push(
          `${workspace}: export ${specifier} points at ${target}, which does not exist`
        );
      }
    }
    for (const field of dependencyFields) {
      const declared = pkg[field] ?? {};
      const locked = entry[field] ?? {};
      for (const name of Object.keys(declared)) {
        if (!(name in locked)) {
          failures.push(
            `${workspace}: ${field} ${name} is missing from bun.lock — run bun install`
          );
        }
      }
      for (const name of Object.keys(locked)) {
        if (!(name in declared)) {
          failures.push(
            `${workspace}: lockfile lists ${name} under ${field} but package.json does not — run bun install`
          );
        }
      }
    }
  }
  return { failures, workspaceCount: workspaces.length };
});

if (isMain(import.meta.url)) {
  NodeRuntime.runMain(
    checkLockSync(process.cwd()).pipe(
      Effect.flatMap(({ failures, workspaceCount }) =>
        Effect.gen(function* report() {
          if (failures.length === 0) {
            yield* Console.error(
              `lock-sync: clean (${workspaceCount} workspaces checked)`
            );
            return;
          }
          yield* Console.error("lock-sync: FAILED");
          for (const failure of failures) {
            yield* Console.error(`  ${failure}`);
          }
          yield* setExitCode(1);
        })
      ),
      Effect.provide(NodeServices.layer)
    )
  );
}
