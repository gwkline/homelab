// Port of apps/t3code/tests/agent-state.test.sh, keeping its assertions:
//   - restore copies the PVC state in, skips excluded names, keeps image files
//   - save mirrors new files and deletions (a logout persists), keeps excluded
//     names container-local and drops copies older syncs left on the PVC
//   - session transcripts (claude projects/, codex sessions/) persist
//   - a live WAL-mode database with an open writer is saved through the backup
//     API: the copy passes integrity_check, holds every committed row, and has
//     no -wal/-shm beside it; a deleted database leaves the PVC too
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect } from "effect";
import type { FileSystem } from "effect";
import { afterEach, assert } from "vitest";

import { agentStateRestore, agentStateSave } from "../agent-state.ts";

const roots: string[] = [];

const makeFixture = (): { home: string; state: string; lock: string } => {
  const root = mkdtempSync(path.join(tmpdir(), "agent-state-"));
  roots.push(root);
  const home = path.join(root, "home");
  const state = path.join(root, "state");
  mkdirSync(home, { recursive: true });
  mkdirSync(state, { recursive: true });
  return { home, lock: path.join(root, "lock"), state };
};

afterEach(() => {
  for (const root of roots) {
    rmSync(root, { force: true, recursive: true });
  }
  roots.length = 0;
});

const at = (...parts: readonly string[]): string => path.join(...parts);

const withFileSystem = <A, E>(
  effect: Effect.Effect<A, E, FileSystem.FileSystem>
): Effect.Effect<A, E> => Effect.provide(effect, NodeFileSystem.layer);

it.live(
  "restore copies the PVC state in, skips excluded names and keeps image files",
  () =>
    withFileSystem(
      Effect.gen(function* run() {
        const { home, state } = makeFixture();
        mkdirSync(at(state, ".claude", "projects", "p"), { recursive: true });
        mkdirSync(at(state, ".claude", "shell-snapshots"), {
          recursive: true,
        });
        mkdirSync(at(state, "opencode", "share", "log"), { recursive: true });
        mkdirSync(at(home, ".claude"), { recursive: true });
        writeFileSync(at(state, ".claude", ".credentials.json"), "creds");
        writeFileSync(
          at(state, ".claude", "projects", "p", "s.jsonl"),
          "transcript"
        );
        writeFileSync(at(state, ".claude", "shell-snapshots", "x.sh"), "snap");
        writeFileSync(
          at(state, "opencode", "share", "log", "x.log"),
          "old-log"
        );
        writeFileSync(at(home, ".claude", "settings.json"), "image-default");

        yield* agentStateRestore({ home, stateDir: state });

        assert.isTrue(existsSync(at(home, ".claude", ".credentials.json")));
        assert.isTrue(
          existsSync(at(home, ".claude", "projects", "p", "s.jsonl")),
          "restore missed a claude session transcript"
        );
        assert.isFalse(
          existsSync(at(home, ".claude", "shell-snapshots")),
          "restore copied an excluded dir"
        );
        assert.isFalse(
          existsSync(at(home, ".local", "share", "opencode", "log")),
          "restore copied opencode logs"
        );
        assert.isTrue(
          existsSync(at(home, ".claude", "settings.json")),
          "restore removed an image file"
        );
      })
    )
);

it.live(
  "save mirrors additions and deletions, keeps excluded names local and drops stale copies",
  () =>
    withFileSystem(
      Effect.gen(function* run() {
        const { home, state, lock } = makeFixture();
        mkdirSync(at(state, ".claude", "projects", "p"), { recursive: true });
        mkdirSync(at(state, ".claude", "shell-snapshots"), {
          recursive: true,
        });
        mkdirSync(at(state, "opencode", "share", "log"), { recursive: true });
        writeFileSync(at(state, ".claude", ".credentials.json"), "creds");
        writeFileSync(
          at(state, ".claude", "projects", "p", "s.jsonl"),
          "transcript"
        );
        writeFileSync(at(state, ".claude", "shell-snapshots", "x.sh"), "snap");
        writeFileSync(
          at(state, "opencode", "share", "log", "x.log"),
          "old-log"
        );

        // The save follows a restore the way the pod's start-up does; the
        // restore is what puts the image's home directories in place.
        yield* agentStateRestore({ home, stateDir: state });

        mkdirSync(at(home, ".claude", "projects", "q"), { recursive: true });
        mkdirSync(at(home, ".claude", "statsig"), { recursive: true });
        mkdirSync(at(home, ".codex", "log"), { recursive: true });
        mkdirSync(at(home, ".codex", "sessions"), { recursive: true });
        writeFileSync(at(home, ".claude", "settings.json"), "image-default");
        writeFileSync(at(home, ".claude", "settings.local.json"), "new");
        writeFileSync(at(home, ".claude", "projects", "q", "s.jsonl"), "t");
        writeFileSync(at(home, ".claude", "statsig", "cache"), "s");
        writeFileSync(at(home, ".codex", "log", "codex.log"), "l");
        writeFileSync(at(home, ".codex", "sessions", "rollout.jsonl"), "r");
        writeFileSync(at(home, ".codex", "auth.json"), "auth");
        // A logout stays logged out once the save mirrors deletions.
        rmSync(at(home, ".claude", ".credentials.json"));

        yield* agentStateSave({ home, lockPath: lock, stateDir: state });

        assert.isTrue(
          existsSync(at(state, ".claude", "settings.local.json")),
          "save missed a new file"
        );
        assert.isTrue(
          existsSync(at(state, ".codex", "auth.json")),
          "save missed codex auth"
        );
        assert.isFalse(
          existsSync(at(state, ".claude", ".credentials.json")),
          "logout did not propagate"
        );
        assert.isTrue(
          existsSync(at(state, ".claude", "projects", "q", "s.jsonl")),
          "claude session transcript not saved"
        );
        assert.isTrue(
          existsSync(at(state, ".codex", "sessions", "rollout.jsonl")),
          "codex session not saved"
        );
        assert.isFalse(
          existsSync(at(state, ".claude", "statsig")),
          "claude cache reached the PVC"
        );
        assert.isFalse(
          existsSync(at(state, ".claude", "shell-snapshots")),
          "excluded dir on the PVC was kept"
        );
        assert.isFalse(
          existsSync(at(state, ".codex", "log")),
          "codex log reached the PVC"
        );
        assert.isFalse(
          existsSync(at(state, "opencode", "share", "log")),
          "stale opencode log copy was kept"
        );
        assert.isFalse(existsSync(lock), "lock left behind");
      })
    )
);

it.live(
  "a live WAL database is saved intact and a deleted database leaves the PVC",
  () => {
    const { home, state, lock } = makeFixture();
    const opencode = at(home, ".local", "share", "opencode");
    mkdirSync(opencode, { recursive: true });

    // Rows committed into the WAL and never checkpointed; the writer stays open.
    const writer = new DatabaseSync(at(opencode, "opencode.db"));
    writer.exec("PRAGMA journal_mode=WAL");
    writer.exec("PRAGMA wal_autocheckpoint=0");
    writer.exec("CREATE TABLE t (v TEXT)");
    const insert = writer.prepare("INSERT INTO t VALUES (?)");
    writer.exec("BEGIN");
    for (let i = 0; i < 5000; i += 1) {
      insert.run("x".repeat(100));
    }
    writer.exec("COMMIT");

    const saved = at(state, "opencode", "share", "opencode.db");

    return withFileSystem(
      Effect.gen(function* run() {
        assert.isAbove(
          statSync(at(opencode, "opencode.db-wal")).size,
          0,
          "fixture: rows should still be in the WAL"
        );
        // A torn copy from an older sync must not survive beside the new one.
        mkdirSync(at(state, "opencode", "share"), { recursive: true });
        writeFileSync(
          at(state, "opencode", "share", "opencode.db-wal"),
          "garbage"
        );

        yield* agentStateSave({ home, lockPath: lock, stateDir: state });

        assert.isTrue(existsSync(saved), "database not saved");
        assert.isFalse(existsSync(`${saved}-wal`));
        assert.isFalse(existsSync(`${saved}-shm`));
        const check = new DatabaseSync(saved);
        try {
          assert.equal(
            check.prepare("PRAGMA integrity_check").get()?.integrity_check,
            "ok",
            "saved database is damaged"
          );
          assert.equal(
            check.prepare("SELECT count(*) AS c FROM t").get()?.c,
            5000,
            "saved database is incomplete"
          );
        } finally {
          check.close();
        }

        writer.close();
        rmSync(at(opencode, "opencode.db"), { force: true });
        rmSync(at(opencode, "opencode.db-wal"), { force: true });
        rmSync(at(opencode, "opencode.db-shm"), { force: true });

        yield* agentStateRestore({ home, stateDir: state });
        const restored = new DatabaseSync(at(opencode, "opencode.db"));
        try {
          assert.equal(
            restored.prepare("SELECT count(*) AS c FROM t").get()?.c,
            5000,
            "restored database is incomplete"
          );
        } finally {
          restored.close();
        }

        rmSync(at(opencode, "opencode.db"), { force: true });
        rmSync(at(opencode, "opencode.db-wal"), { force: true });
        rmSync(at(opencode, "opencode.db-shm"), { force: true });

        yield* agentStateSave({ home, lockPath: lock, stateDir: state });
        assert.isFalse(existsSync(saved), "deleted database stayed on the PVC");
      })
    );
  }
);
