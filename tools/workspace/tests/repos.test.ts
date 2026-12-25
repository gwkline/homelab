import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { NodeFileSystem, NodePath } from "@effect/platform-node";
import { it } from "@effect/vitest";
import type { CommandResult } from "@homelab/process/command";
import { makeProcessFake, makeProcessScript } from "@homelab/process/fake";
import type { Process } from "@homelab/process/process";
import type { FileSystem, Path } from "effect";
import { Effect, Layer } from "effect";
import { afterEach, assert } from "vitest";

import { decodeSettings } from "../src/config.ts";
import { formatSyncReport } from "../src/report.ts";
import { syncRepos } from "../src/repos.ts";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots) {
    rmSync(root, { force: true, recursive: true });
  }
  roots.length = 0;
});

const makeRoot = (): string => {
  const root = mkdtempSync(path.join(tmpdir(), "homelab-repos-"));
  roots.push(root);
  return root;
};

const gitResult = (exitCode: number): CommandResult => ({
  command: "git",
  exitCode,
  stderr: "",
  stdout: "",
});

const withServices = <A, E>(
  script: ReturnType<typeof makeProcessScript>,
  effect: Effect.Effect<A, E, Process | FileSystem.FileSystem | Path.Path>
): Effect.Effect<A, E> =>
  Effect.provide(
    effect,
    Layer.mergeAll(
      NodeFileSystem.layer,
      NodePath.layer,
      makeProcessFake(script)
    )
  );

it("an empty sync report has no log lines", () => {
  assert.deepEqual(
    formatSyncReport({ directory: "/data/repos", results: [] }),
    []
  );
});

it.effect("sync creates the repos directory and clones each missing repo", () =>
  Effect.gen(function* clones() {
    const root = makeRoot();
    const data = path.join(root, "data");
    const script = makeProcessScript();
    script.results.push(gitResult(0), gitResult(0));
    const settings = yield* decodeSettings({
      DATA_DIR: data,
      WORKSPACE_REPOS:
        "https://example.test/alpha.git  https://example.test/beta",
    });
    const report = yield* withServices(script, syncRepos(settings));
    const directory = path.join(data, "repos");
    assert.equal(report.directory, directory);
    assert.isTrue(existsSync(directory));
    assert.deepEqual(
      report.results.map((result) => [
        result.name,
        result.action,
        result.outcome,
      ]),
      [
        ["alpha", "clone", "succeeded"],
        ["beta", "clone", "succeeded"],
      ]
    );
    assert.deepEqual(
      script.calls.map((call) => call.args),
      [
        [
          "clone",
          "https://example.test/alpha.git",
          path.join(directory, "alpha"),
        ],
        ["clone", "https://example.test/beta", path.join(directory, "beta")],
      ]
    );
    assert.deepEqual(
      script.calls.map((call) => call.timeoutMs),
      [600_000, 600_000]
    );
    assert.deepEqual(formatSyncReport(report), [
      "[workspace] cloning https://example.test/alpha.git",
      "[workspace] cloning https://example.test/beta",
    ]);
  })
);

it.effect(
  "an existing clone is fast-forwarded, and a failed pull keeps it",
  () =>
    Effect.gen(function* pull() {
      const root = makeRoot();
      const data = path.join(root, "data");
      const alpha = path.join(data, "repos", "alpha");
      mkdirSync(path.join(alpha, ".git"), { recursive: true });
      const script = makeProcessScript();
      script.results.push(gitResult(1));
      const settings = yield* decodeSettings({
        DATA_DIR: data,
        WORKSPACE_REPOS: "https://example.test/alpha.git",
      });
      const report = yield* withServices(script, syncRepos(settings));
      assert.deepEqual(report.results, [
        {
          action: "pull",
          name: "alpha",
          outcome: "failed",
          url: "https://example.test/alpha.git",
        },
      ]);
      assert.deepEqual(script.calls[0]?.args, [
        "-C",
        alpha,
        "pull",
        "--ff-only",
      ]);
      assert.isTrue(existsSync(path.join(alpha, ".git")));
      assert.deepEqual(formatSyncReport(report), [
        "[workspace] updating alpha",
        "[workspace] WARN: pull failed for alpha, keeping existing copy",
      ]);
    })
);

it.effect("a failed clone reports both the attempt and the error", () =>
  Effect.gen(function* cloneFailure() {
    const root = makeRoot();
    const data = path.join(root, "data");
    const script = makeProcessScript();
    script.results.push(gitResult(1));
    const settings = yield* decodeSettings({
      DATA_DIR: data,
      WORKSPACE_REPOS: "https://example.test/alpha.git",
    });
    const report = yield* withServices(script, syncRepos(settings));
    assert.equal(report.results[0]?.outcome, "failed");
    assert.deepEqual(formatSyncReport(report), [
      "[workspace] cloning https://example.test/alpha.git",
      "[workspace] ERROR: clone failed for https://example.test/alpha.git (private? check the github-token secret)",
    ]);
  })
);

it.effect("a git that cannot start is a failed repo, not a failed sync", () =>
  Effect.gen(function* spawnFailure() {
    const root = makeRoot();
    const data = path.join(root, "data");
    const script = makeProcessScript();
    const settings = yield* decodeSettings({
      DATA_DIR: data,
      WORKSPACE_REPOS: "https://example.test/alpha.git",
    });
    const report = yield* withServices(script, syncRepos(settings));
    assert.equal(report.results[0]?.outcome, "failed");
  })
);
