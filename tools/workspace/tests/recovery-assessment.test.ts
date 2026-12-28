import { ChildProcess, execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { lstat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { it } from "@effect/vitest";
import { Effect } from "effect";
import { afterEach, assert, vi } from "vitest";

import { assessRecovery } from "../src/recovery-assessment.ts";

vi.mock("node:child_process", { spy: true });
vi.mock("node:fs/promises", { spy: true });

const roots: string[] = [];
const privateText = "synthetic-private-material";
const spawned = vi.mocked(spawn);
const stat = vi.mocked(lstat);
const { join } = path;

afterEach(() => {
  vi.restoreAllMocks();
  spawned.mockClear();
  stat.mockClear();
  vi.useRealTimers();
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

const git = (directory: string, ...args: string[]): string =>
  execFileSync("git", ["-C", directory, ...args], {
    env: {
      PATH: process.env["PATH"],
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_SYSTEM: "/dev/null",
      GIT_AUTHOR_NAME: "Fixture",
      GIT_AUTHOR_EMAIL: "fixture@example.test",
      GIT_COMMITTER_NAME: "Fixture",
      GIT_COMMITTER_EMAIL: "fixture@example.test",
      GIT_ALLOW_PROTOCOL: "file",
      GIT_TERMINAL_PROMPT: "0",
    },
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();

const fixture = (pushed = false) => {
  const root = mkdtempSync(join(tmpdir(), "recovery-fixture-"));
  roots.push(root);
  const repo = join(root, "generic-private-repo");
  git(root, "init", "-b", "fixture", repo);
  writeFileSync(join(repo, "tracked"), privateText);
  writeFileSync(join(repo, ".gitignore"), "ignored\n");
  git(repo, "add", "tracked", ".gitignore");
  git(repo, "commit", "-m", "fixture");
  if (pushed) {
    const remote = join(root, "generic-private-remote");
    git(root, "init", "--bare", remote);
    git(repo, "remote", "add", "fixture", remote);
    git(repo, "push", "fixture", "refs/heads/fixture");
  }
  const lifecycleMetadata = join(root, "private-marker");
  writeFileSync(lifecycleMetadata, privateText);
  return {
    root,
    repo,
    evidence: {
      retainedWorktree: repo,
      git: {
        directory: join(repo, ".git"),
        commit: git(repo, "rev-parse", "HEAD"),
        localRef: "refs/heads/fixture",
        remoteTrackingRef: "refs/remotes/fixture/fixture",
      },
      backupAvailability: "present" as const,
      lifecycleMetadata,
      processMetadata: join(root, "process"),
      lockPath: join(root, "lock"),
      proposedTarget: join(root, "target"),
    },
  };
};

type Evidence = Parameters<typeof assessRecovery>[0][0];
const assess = (first: Evidence, second: Evidence = {}, signal?: AbortSignal) =>
  assessRecovery([first, second], signal);

const serialize = (output: unknown): string => JSON.stringify(output);

const startAssessment = (evidence: Evidence) =>
  Effect.runPromise(assess(evidence));

it.live.each([true, false])(
  "distinguishes pushed and local-only commits (%s)",
  (pushed) =>
    Effect.gen(function* pushedCommit() {
      const { root, repo, evidence } = fixture(pushed);
      const [first, second] = yield* assess(evidence);
      assert.equal(first.item, "item-1");
      assert.equal(first.status, "recoverable_committed_material");
      assert.equal(first.probes.localRef, "present");
      assert.equal(
        first.probes.remoteTrackingRef,
        pushed ? "present" : "absent"
      );
      assert.equal(second.item, "item-2");
      assert.equal(second.status, "unverified");

      assert.deepEqual(
        spawned.mock.calls.map((call) => call[1]?.[3]),
        [
          "cat-file",
          "show-ref",
          "merge-base",
          "show-ref",
          ...(pushed ? ["merge-base"] : []),
        ]
      );
      for (const [command, args, options] of spawned.mock.calls) {
        assert.equal(command, "git");
        assert.deepEqual(args?.slice(0, 3), [
          "--no-optional-locks",
          "--no-replace-objects",
          `--git-dir=${evidence.git.directory}`,
        ]);
        assert.equal(options?.stdio, "ignore");
        assert.isNotTrue(options?.shell);
        assert.deepInclude(options?.env ?? {}, {
          GIT_ALLOW_PROTOCOL: "",
          GIT_NO_LAZY_FETCH: "1",
          GIT_TERMINAL_PROMPT: "0",
        });
      }
      const output = serialize([first, second]);
      for (const privateValue of [
        root,
        repo,
        "generic-private-repo",
        "generic-private-remote",
        evidence.git.commit,
        evidence.git.localRef,
        evidence.git.remoteTrackingRef,
        "private-marker",
        privateText,
      ]) {
        assert.notInclude(output, privateValue);
      }
    })
);

it.live.each([
  { kind: "dirty_tracked", file: "tracked" },
  { kind: "ignored_or_untracked", file: "ignored" },
  { kind: "ignored_or_untracked", file: "untracked" },
] as const)(
  "keeps private unsaved evidence distinct: $file",
  ({ kind, file }) =>
    Effect.gen(function* unsavedChanges() {
      const { repo, evidence } = fixture();
      writeFileSync(join(repo, file), `${privateText}-changed`);
      const [first] = yield* assess({ ...evidence, unsavedEvidence: kind });
      assert.equal(first.status, "possible_uncommitted_loss");
      assert.equal(first.probes.object, "present");
      assert.notInclude(serialize(first), privateText);
    })
);

it.live(
  "does not report inaccessible metadata, absence of backup, or a collision as recovered",
  () =>
    Effect.gen(function* unavailableEvidence() {
      const { evidence } = fixture();
      stat.mockRejectedValueOnce(
        Object.assign(new Error(privateText), { code: "EACCES" })
      );
      symlinkSync(
        join(evidence.proposedTarget, "missing"),
        evidence.proposedTarget
      );
      const [first, second] = yield* assess(evidence, {
        ...evidence,
        backupAvailability: "absent",
      });
      assert.equal(first.item, "item-1");
      assert.equal(first.status, "evidence_unavailable");
      assert.equal(first.probes.object, "inaccessible");
      assert.equal(second.item, "item-2");
      assert.equal(second.status, "evidence_unavailable");
      assert.equal(second.probes.backup, "absent");
      assert.isTrue(second.targetCollision);
      assert.notInclude(serialize(first), privateText);
      const [collision] = yield* assess(evidence);
      assert.equal(collision.status, "unverified");
      assert.isTrue(collision.targetCollision);
    })
);

it.live("keeps incomplete or ambiguous evidence unverified", () =>
  Effect.gen(function* ambiguousEvidence() {
    const { root, evidence } = fixture();
    const [ambiguous, empty] = yield* assess({
      retainedWorktree: join(root, "missing"),
      lifecycleMetadata: evidence.lifecycleMetadata,
    });
    assert.equal(ambiguous.probes.retainedWorktree, "absent");
    assert.equal(ambiguous.probes.lifecycle, "present");
    assert.equal(ambiguous.probes.object, "unverified");
    assert.equal(ambiguous.status, "unverified");
    assert.equal(empty.status, "unverified");
    assert.isFalse(empty.targetCollision);
    assert.lengthOf(spawned.mock.calls, 0);
  })
);

it.live(
  "rejects option and command injection and fails closed for incomplete Git evidence",
  () =>
    Effect.gen(function* invalidEvidence() {
      const { evidence } = fixture();
      const [invalid, missing] = yield* assess(
        { ...evidence, git: { ...evidence.git, commit: "--help" } },
        { ...evidence, git: { ...evidence.git, commit: "0".repeat(40) } }
      );
      assert.equal(invalid.status, "evidence_unavailable");
      assert.equal(missing.status, "evidence_unavailable");
      assert.equal(missing.probes.object, "error");
      const [unsafe] = yield* assess({
        ...evidence,
        git: { ...evidence.git, localRef: "refs/heads/fixture;git fetch" },
      });
      assert.equal(unsafe.probes.localRef, "error");
      assert.equal(unsafe.status, "evidence_unavailable");
      assert.deepEqual(
        spawned.mock.calls.map((call) => call[1]?.[3]),
        ["cat-file", "cat-file", "show-ref"]
      );
      assert.isFalse(
        spawned.mock.calls.some((call) =>
          call[1]?.some((arg) => arg.includes("fetch"))
        )
      );
    })
);

it.live("does not run any probes for a cancelled scan", () =>
  Effect.gen(function* cancelledScan() {
    const { evidence } = fixture();
    const [first, second] = yield* assess(
      evidence,
      evidence,
      AbortSignal.abort()
    );
    assert.equal(first.status, "evidence_unavailable");
    assert.equal(first.probes.object, "interrupted");
    assert.equal(second.status, "evidence_unavailable");
    assert.lengthOf(spawned.mock.calls, 0);
    assert.lengthOf(stat.mock.calls, 0);
  })
);

it.live.each(["signal", "timeout"] as const)(
  "waits for completion after %s",
  (mode) =>
    Effect.gen(function* incompleteScan() {
      const { evidence } = fixture();
      vi.useFakeTimers();
      const child = new ChildProcess();
      const kill = vi.spyOn(child, "kill").mockImplementation(() => {
        child.emit("close", null, "SIGKILL");
        return true;
      });
      const started = Promise.withResolvers<null>();
      spawned.mockImplementationOnce(() => {
        started.resolve(null);
        return child;
      });
      const pending = startAssessment(evidence);
      yield* Effect.promise(() => started.promise);
      if (mode === "signal") {
        child.emit("close", null, "SIGTERM");
      } else {
        yield* Effect.promise(() => vi.advanceTimersByTimeAsync(5000));
      }
      const [first] = yield* Effect.promise(() => pending);
      assert.equal(first.status, "evidence_unavailable");
      assert.equal(
        first.probes.object,
        mode === "signal" ? "interrupted" : "timeout"
      );
      assert.equal(kill.mock.calls.length, mode === "signal" ? 0 : 1);
    })
);
