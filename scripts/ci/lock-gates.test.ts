import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { NodeServices } from "@effect/platform-node";
import { expect, it } from "@effect/vitest";
import type { TestContext } from "@effect/vitest";
import { Effect } from "effect";

import { checkCommittedLock } from "./lock-committed.ts";
import { checkLockSync } from "./lock-sync.ts";

const fixture = (t: Pick<TestContext, "onTestFinished">) => {
  const root = mkdtempSync(path.join(tmpdir(), "lock-gates-test-"));
  t.onTestFinished(() => rmSync(root, { force: true, recursive: true }));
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

it.live(
  "lock sync skips missing wildcard roots and accepts an empty workspace list",
  (t) => {
    const { root } = fixture(t);
    return Effect.gen(function* verifyEmpty() {
      expect(yield* checkSync(root)).toStrictEqual({
        failures: [],
        workspaceCount: 0,
      });
    });
  }
);

it.live(
  "lock sync checks export targets and dependency names, not versions",
  (t) => {
    const { root, write } = fixture(t);
    return Effect.gen(function* verifyLock() {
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
      expect(yield* checkSync(root)).toStrictEqual({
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
      expect(yield* checkSync(root)).toStrictEqual({
        failures: [],
        workspaceCount: 2,
      });
    });
  }
);

it.live("lock sync fails on an unreadable lockfile", (t) => {
  const { root } = fixture(t);
  rmSync(path.join(root, "package-lock.json"));
  return Effect.gen(function* verifyMissingLock() {
    expect(yield* Effect.flip(checkSync(root))).toHaveProperty(
      "message",
      expect.stringMatching(/package-lock\.json/u)
    );
  });
});

it.live(
  "committed lock skips unchanged manifests, ignores working fixes and cleans up",
  (t) => {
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
    return Effect.gen(function* verifyCommittedTree() {
      expect(yield* check).toBe(0);

      write("packages/a/package.json", { name: "a", version: "1.0.0" });
      git("add", "packages/a/package.json");
      git("commit", "-qm", "add workspace without updating lock");
      write("package-lock.json", {
        lockfileVersion: 3,
        packages: { "packages/a": { version: "1.0.0" } },
      });
      expect(yield* check).toBe(1);
      expect(
        git("worktree", "list", "--porcelain").match(/^worktree /gmu)?.length
      ).toBe(1);
    });
  }
);
