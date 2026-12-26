import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Console, Effect, FileSystem } from "effect";

import { isMain, runCommand, setExitCode } from "./gate-cli.ts";
import { checkLockSync } from "./lock-sync.ts";

const base = "origin/effect-v4-rebuild";

const invalidLock =
  "the committed lockfile is out of sync or not installable — the working tree cannot save a push";

const changedManifests = (diff: string): string[] =>
  diff
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && line.endsWith("package.json"));

const checkWorktree = Effect.fnUntraced(function* checkWorktree(root: string) {
  const fs = yield* FileSystem.FileSystem;
  const worktree = yield* Effect.acquireRelease(
    fs.makeTempDirectory({ prefix: "lock-committed-" }),
    (directory) =>
      runCommand("git", ["worktree", "remove", "--force", directory], {
        cwd: root,
        quiet: true,
      }).pipe(
        Effect.catch(() =>
          fs.remove(directory, { force: true, recursive: true })
        ),
        Effect.orDie
      )
  );

  const checkout = yield* Effect.result(
    runCommand("git", ["worktree", "add", "--detach", worktree, "HEAD"], {
      cwd: root,
      quiet: true,
    })
  );
  if (checkout._tag === "Failure") {
    const error = checkout.failure;
    const detail =
      error._tag === "CommandFailure"
        ? `Error: ${error.message}`
        : String(error);
    return `could not check out HEAD: ${detail}`;
  }

  // The detached tree has no installed Effect dependencies; read its
  // manifests and lockfile with the already-loaded checker.
  const validation = yield* Effect.result(checkLockSync(worktree));
  if (validation._tag === "Failure" || validation.success.failures.length > 0) {
    return invalidLock;
  }
  const install = yield* Effect.result(
    runCommand(
      "bun",
      ["install", "--frozen-lockfile", "--ignore-scripts", "--dry-run"],
      {
        cwd: worktree,
        quiet: true,
      }
    )
  );
  return install._tag === "Failure" ? invalidLock : undefined;
}, Effect.scoped);

export const checkCommittedLock = Effect.fnUntraced(
  function* checkCommittedLock(root: string) {
    const diff = yield* runCommand(
      "git",
      ["diff", "--name-only", `${base}...HEAD`],
      {
        cwd: root,
      }
    );
    const changed = changedManifests(diff);
    yield* Console.error(
      `lock-committed: ${changed.length === 0 ? "no package.json in the committed diff" : `${changed.length} package.json changed in the committed diff`}`
    );
    if (changed.length === 0) {
      return 0;
    }
    const failure = yield* checkWorktree(root);
    if (failure !== undefined) {
      yield* Console.error("lock-committed: FAILED");
      yield* Console.error(`  ${failure}`);
      return 1;
    }
    yield* Console.error(
      "lock-committed: clean (checked out HEAD, not the working tree)"
    );
    return 0;
  }
);

if (isMain(import.meta.url)) {
  NodeRuntime.runMain(
    checkCommittedLock(process.cwd()).pipe(
      Effect.flatMap(setExitCode),
      Effect.provide(NodeServices.layer)
    )
  );
}
