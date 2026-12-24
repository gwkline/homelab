import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { NodeServices } from "@effect/platform-node";
import { Effect } from "effect";

import { checkCommittedLock } from "./lock-committed.ts";
import { checkLockSync } from "./lock-sync.ts";

const fixture = (t: { after: (cleanup: () => void) => void }) => {
  const root = mkdtempSync(path.join(tmpdir(), "lock-gates-test-"));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const write = (file: string, contents: unknown) => {
    const target = path.join(root, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, JSON.stringify(contents));
  };
  write("package.json", { workspaces: ["packages/*", "missing/*"] });
  write("package-lock.json", { packages: {} });
  return { root, write };
};

const checkSync = (root: string) =>
  checkLockSync(root).pipe(Effect.provide(NodeServices.layer));

test("lock sync skips missing wildcard roots and accepts an empty workspace list", (t) => {
  const { root } = fixture(t);
  return Effect.runPromise(checkSync(root)).then((result) => {
    assert.deepEqual(result, { failures: [], workspaceCount: 0 });
  });
});

test("lock sync checks export targets and dependency names, not versions", (t) => {
  const { root, write } = fixture(t);
  return Effect.runPromise(
    Effect.gen(function* verifyLock() {
      write("packages/a/package.json", {
        dependencies: { present: "2", withoutLock: "1" },
        exports: {
          ".": "./entry.ts",
          "./conditional": { default: "./entry.ts" },
        },
      });
      write("packages/b/package.json", {});
      write("package-lock.json", {
        packages: {
          "packages/a": {
            dependencies: { present: "1", withoutManifest: "1" },
          },
        },
      });
      assert.deepEqual(yield* checkSync(root), {
        failures: [
          "packages/a: export . points at ./entry.ts, which does not exist",
          "packages/a: export ./conditional must map to one file path",
          "packages/a: dependencies withoutLock is missing from package-lock.json — run npm install",
          "packages/a: lockfile lists withoutManifest under dependencies but package.json does not — run npm install",
          "packages/b: no lockfile entry — run npm install",
        ],
        workspaceCount: 2,
      });

      write("packages/a/entry.ts", "");
      write("packages/a/package.json", {
        dependencies: { present: "2" },
        exports: { ".": "./entry.ts" },
      });
      write("package-lock.json", {
        packages: {
          "packages/a": { dependencies: { present: "1" } },
          "packages/b": {},
        },
      });
      assert.deepEqual(yield* checkSync(root), {
        failures: [],
        workspaceCount: 2,
      });
    })
  );
});

test("lock sync fails on an unreadable lockfile", (t) => {
  const { root } = fixture(t);
  rmSync(path.join(root, "package-lock.json"));
  return assert.rejects(
    Effect.runPromise(checkSync(root)),
    /package-lock\.json/u
  );
});

test("committed lock skips unchanged manifests, ignores working fixes and cleans up", (t) => {
  const { root, write } = fixture(t);
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd: root,
      encoding: "utf-8",
      env: {
        ...process.env,
        GIT_AUTHOR_EMAIL: "lock-test@example.invalid",
        GIT_AUTHOR_NAME: "Lock Test",
        GIT_COMMITTER_EMAIL: "lock-test@example.invalid",
        GIT_COMMITTER_NAME: "Lock Test",
      },
      stdio: "pipe",
    });
  const check = checkCommittedLock(root).pipe(
    Effect.provide(NodeServices.layer)
  );
  git("init", "-q");
  git("add", ".");
  git("commit", "-qm", "base");
  git("update-ref", "refs/remotes/origin/effect-v4-rebuild", "HEAD");
  return Effect.runPromise(
    Effect.gen(function* verifyCommittedTree() {
      assert.equal(yield* check, 0);

      write("packages/a/package.json", { name: "a", version: "1.0.0" });
      git("add", "packages/a/package.json");
      git("commit", "-qm", "add workspace without updating lock");
      write("package-lock.json", {
        lockfileVersion: 3,
        packages: { "packages/a": { version: "1.0.0" } },
      });
      assert.equal(yield* check, 1);
      assert.equal(
        git("worktree", "list", "--porcelain").match(/^worktree /gmu)?.length,
        1
      );
    })
  );
});
