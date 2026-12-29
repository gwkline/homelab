import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import sqlite, { DatabaseSync } from "node:sqlite";

import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Effect, Fiber, Layer } from "effect";
import type { FileSystem } from "effect";
import { afterEach, assert, vi } from "vitest";

import {
  AgentStateIO,
  AgentStateIOLive,
  AgentStateNativeError,
} from "../agent-state-io.ts";
import type { AgentStateOperations } from "../agent-state-io.ts";
import { agentStateRestore, agentStateSave } from "../agent-state.ts";

const roots: string[] = [];

const makeFixture = (): { home: string; state: string; lock: string } => {
  const root = mkdtempSync(path.join(tmpdir(), "agent-state-"));
  roots.push(root);
  vi.stubEnv("AGENT_STATE_SQLITE_CACHE", path.join(root, "cache"));
  vi.stubEnv("AGENT_STATE_SQLITE_MAX_IDLE_SECS", "");
  const home = path.join(root, "home");
  const state = path.join(root, "state");
  mkdirSync(home, { recursive: true });
  mkdirSync(state, { recursive: true });
  return { home, lock: path.join(root, "lock"), state };
};

afterEach(() => {
  vi.unstubAllEnvs();
  for (const root of roots) {
    rmSync(root, { force: true, recursive: true });
  }
  roots.length = 0;
});

const at = (...parts: readonly string[]): string => path.join(...parts);

const sqlValue = (file: string, statement: string, column: string) => {
  const db = new DatabaseSync(file);
  try {
    return db.prepare(statement).get()?.[column];
  } finally {
    db.close();
  }
};

const withFileSystem = <A, E>(
  effect: Effect.Effect<A, E, FileSystem.FileSystem | AgentStateOperations>
): Effect.Effect<A, E> =>
  Effect.provide(effect, [NodeFileSystem.layer, AgentStateIOLive]);

it.live(
  "first boot leaves an empty volume untouched and a competing save waits for the lock",
  () =>
    withFileSystem(
      Effect.scoped(
        Effect.gen(function* waitForLock() {
          const { home, state, lock } = makeFixture();
          rmSync(state, { recursive: true });
          const save = agentStateSave({
            home,
            lockPath: lock,
            stateDir: state,
          });
          yield* agentStateRestore({ home, stateDir: state });
          yield* save;
          assert.isFalse(existsSync(state));
          assert.isFalse(existsSync(lock));

          mkdirSync(lock);
          mkdirSync(at(home, ".claude"));
          writeFileSync(at(home, ".claude", "queued"), "queued");
          const queued = yield* Effect.forkScoped(save);
          yield* Effect.sleep("500 millis");
          assert.isFalse(existsSync(at(state, ".claude", "queued")));
          rmSync(lock, { recursive: true });
          yield* Fiber.join(queued);
          assert.isTrue(existsSync(at(state, ".claude", "queued")));
          assert.isFalse(existsSync(lock));
        })
      )
    )
);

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

        writer.exec("INSERT INTO t VALUES ('new WAL commit')");
        yield* agentStateSave({ home, lockPath: lock, stateDir: state });
        assert.equal(
          sqlValue(saved, "SELECT count(*) AS count FROM t", "count"),
          5001
        );
        const unchanged = statSync(saved).ino;
        yield* agentStateSave({ home, lockPath: lock, stateDir: state });
        assert.equal(
          statSync(saved).ino,
          unchanged,
          "unchanged WAL backup was rewritten"
        );

        writer.close();
        rmSync(at(opencode, "opencode.db"), { force: true });
        rmSync(at(opencode, "opencode.db-wal"), { force: true });
        rmSync(at(opencode, "opencode.db-shm"), { force: true });

        yield* agentStateRestore({ home, stateDir: state });
        const restored = new DatabaseSync(at(opencode, "opencode.db"));
        try {
          assert.equal(
            restored.prepare("SELECT count(*) AS c FROM t").get()?.c,
            5001,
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
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            if (writer.isOpen) {
              writer.close();
            }
          })
        )
      )
    );
  }
);

const marker = (file: string) => sqlValue(file, "SELECT v FROM marker", "v");

const makeDatabase = () => {
  const { home, lock, state } = makeFixture();
  const opencode = at(home, ".local", "share", "opencode");
  mkdirSync(opencode, { recursive: true });
  const source = at(opencode, "opencode.db");
  const saved = at(state, "opencode", "share", "opencode.db");
  const db = new DatabaseSync(source);
  try {
    db.exec(
      "CREATE TABLE marker (v TEXT); INSERT INTO marker VALUES ('original')"
    );
  } finally {
    db.close();
  }
  const update = (value: string) => {
    const writer = new DatabaseSync(source);
    try {
      writer.prepare("UPDATE marker SET v=?").run(value);
    } finally {
      writer.close();
    }
  };
  return {
    opencode,
    save: agentStateSave({ home, lockPath: lock, stateDir: state }),
    saved,
    source,
    update,
  };
};

it.effect("keeps the previous snapshot when an injected backup fails", () =>
  withFileSystem(
    Effect.gen(function* preservesSnapshot() {
      const { save, saved, source, update } = makeDatabase();
      yield* save;
      update("new version");
      const native = yield* AgentStateIO;
      const failingBackup = Layer.succeed(AgentStateIO, {
        ...native,
        backup: () =>
          Effect.fail(new AgentStateNativeError({ code: undefined })),
      });
      const failure = yield* save.pipe(
        Effect.provide(failingBackup),
        Effect.flip
      );
      assert.include(failure, {
        kind: "sqlite",
        message: "cannot back up the database",
        path: source,
      });
      assert.equal(marker(saved), "original");
      yield* save;
      assert.equal(marker(saved), "new version");
    })
  )
);

it.effect("refreshes the snapshot when injected metadata is unavailable", () =>
  withFileSystem(
    Effect.gen(function* bypassesTheCache() {
      const { save, saved } = makeDatabase();
      yield* save;
      const inode = statSync(saved).ino;
      const native = yield* AgentStateIO;
      const failingStat = Layer.succeed(AgentStateIO, {
        ...native,
        stat: () => Effect.fail(new AgentStateNativeError({ code: "EACCES" })),
      });
      yield* save.pipe(Effect.provide(failingStat));
      assert.notEqual(statSync(saved).ino, inode);
      assert.equal(marker(saved), "original");
    })
  )
);

it.live(
  "idle SQLite cache expires after 24h and cannot hide changes or damage",
  () =>
    withFileSystem(
      Effect.gen(function* checkCache() {
        const { opencode, save, saved, source, update } = makeDatabase();
        yield* save;
        const inode = () => statSync(saved).ino;
        const initial = inode();
        yield* save;
        assert.equal(inode(), initial);

        const cache = process.env.AGENT_STATE_SQLITE_CACHE ?? "";
        const [record] = readdirSync(cache);
        assert.isDefined(record);
        if (record === undefined) {
          return;
        }
        const recordPath = at(cache, record);
        const ageRecord = (minutes: number) => {
          const recordData = JSON.parse(readFileSync(recordPath, "utf-8"));
          recordData.recorded_ns = (Date.now() - minutes * 60_000) * 1e6;
          writeFileSync(recordPath, JSON.stringify(recordData));
        };
        ageRecord(31);
        yield* save;
        assert.equal(
          inode(),
          initial,
          "rewrote unchanged snapshot at 31 minutes"
        );
        ageRecord(24 * 60 + 1);
        yield* save;
        assert.notEqual(inode(), initial, "expired snapshot was not refreshed");
        const beforeInvalid = inode();
        writeFileSync(recordPath, "{invalid");
        yield* save;
        assert.notEqual(
          inode(),
          beforeInvalid,
          "invalid cache did not force backup"
        );

        const before = statSync(source);
        update("changed!");
        utimesSync(source, before.atime, before.mtime);
        assert.equal(statSync(source).size, before.size);
        yield* save;
        assert.equal(marker(saved), "changed!");

        writeFileSync(saved, "corrupt backup");
        yield* save;
        assert.equal(
          sqlValue(saved, "PRAGMA integrity_check", "integrity_check"),
          "ok"
        );
        assert.equal(marker(saved), "changed!");
        rmSync(saved);
        yield* save;
        assert.equal(marker(saved), "changed!");

        writeFileSync(`${saved}-wal`, "stale");
        yield* save;
        assert.isFalse(existsSync(`${saved}-wal`));

        const beforeJournal = inode();
        writeFileSync(`${source}-journal`, "");
        yield* save;
        assert.notEqual(
          inode(),
          beforeJournal,
          "source journal should force a backup"
        );
        rmSync(`${source}-journal`);
        vi.stubEnv("AGENT_STATE_SQLITE_CACHE", source);
        writeFileSync(at(opencode, "other.db"), "not sqlite");
        yield* save;
        assert.equal(
          readFileSync(at(path.dirname(saved), "other.db"), "utf-8"),
          "not sqlite"
        );
      })
    )
);

it.live("retries a rollback database locked by an exclusive writer", () =>
  withFileSystem(
    Effect.scoped(
      Effect.gen(function* waitForCommit() {
        const { save, saved, source } = makeDatabase();
        const writer = yield* Effect.acquireRelease(
          Effect.sync(() => new DatabaseSync(source)),
          (db) => Effect.sync(() => db.close())
        );
        writer.exec("BEGIN EXCLUSIVE; UPDATE marker SET v='locked writer'");
        const commit = yield* Effect.sleep("1 second").pipe(
          Effect.andThen(Effect.sync(() => writer.exec("COMMIT"))),
          Effect.forkScoped
        );
        yield* save;
        yield* Fiber.join(commit);
        assert.equal(
          sqlValue(saved, "PRAGMA integrity_check", "integrity_check"),
          "ok"
        );
        assert.equal(marker(saved), "locked writer");
      })
    )
  )
);

it.live(
  "does not trust a cache snapshot when the source changes during backup",
  () =>
    withFileSystem(
      Effect.gen(function* commitDuringBackup() {
        const { save, saved, update } = makeDatabase();
        update("before backup");
        const { backup } = sqlite;
        const spy = vi
          .spyOn(sqlite, "backup")
          .mockImplementationOnce((...args) =>
            backup(...args).then((result) => {
              update("during backup");
              return result;
            })
          );
        try {
          yield* save;
          assert.equal(marker(saved), "before backup");
        } finally {
          spy.mockRestore();
        }
        yield* save;
        assert.equal(marker(saved), "during backup");
      })
    )
);

it.live.skipIf(process.getuid?.() === 0)(
  "unreadable source aborts without deleting its saved database",
  () =>
    withFileSystem(
      Effect.gen(function* checkUnreadableSource() {
        const { opencode, save, saved } = makeDatabase();
        yield* save;
        chmodSync(opencode, 0);
        try {
          assert.equal((yield* Effect.result(save))._tag, "Failure");
        } finally {
          chmodSync(opencode, 0o700);
        }
        assert.isTrue(existsSync(saved));
      })
    )
);
