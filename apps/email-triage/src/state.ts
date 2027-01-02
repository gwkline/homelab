import { spawnSync } from "node:child_process";
import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { Effect, Schema } from "effect";

import { pipelineFailure } from "./domain.ts";

const io = <A>(tryIo: () => A) =>
  Effect.try({
    catch: () => pipelineFailure("worker state unavailable"),
    try: tryIo,
  });

export const acquireLease = (dir: string) =>
  io(() => {
    mkdirSync(dir, { mode: 0o700, recursive: true });
    const fd = openSync(path.join(dir, ".worker.lock"), "a+", 0o600);
    const lock = spawnSync("/usr/bin/flock", ["-n", "-E", "73", "3"], {
      stdio: ["ignore", "ignore", "ignore", fd],
      timeout: 5000,
    });
    if (lock.status === 0) {
      return fd;
    }
    closeSync(fd);
    if (lock.status === 73) {
      return null;
    }
    throw new Error("lease unavailable");
  });

export const releaseLease = (fd: number | null) =>
  fd === null ? Effect.void : io(() => closeSync(fd)).pipe(Effect.ignore);

const parseFile = (file: string): unknown => {
  try {
    return JSON.parse(readFileSync(file, "utf-8"));
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return undefined;
    }
    throw error;
  }
};

const note = Schema.Struct({
  id: Schema.String,
  unread: Schema.Boolean,
});
const auditEntry = Schema.Struct({
  at: Schema.String,
  id: Schema.String,
  status: Schema.Literals(["attempted", "verified", "uncertain", "absent"]),
});
const stateSchema = Schema.Struct({
  audit: Schema.Array(auditEntry),
  binding: Schema.NullOr(Schema.String),
  dryCursor: Schema.NullOr(Schema.String),
  dryScored: Schema.optionalKey(Schema.Array(Schema.String)),
  evaluationCursor: Schema.NullOr(Schema.String),
  evaluationScored: Schema.optionalKey(Schema.Array(Schema.String)),
  pending: Schema.Array(note),
  writeCursor: Schema.NullOr(Schema.String),
});
export type WorkerState = typeof stateSchema.Type;

const healthSchema = Schema.Struct({
  lastAttemptAt: Schema.String,
  lastSuccessAt: Schema.NullOr(Schema.String),
  outcome: Schema.Literals(["ok", "auth", "scope", "degraded", "error"]),
  version: Schema.Literal(1),
});
export type Health = typeof healthSchema.Type;

const intent = Schema.Struct({
  at: Schema.String,
  id: Schema.String,
  labelIds: Schema.Array(Schema.String),
  model: Schema.String,
  probabilities: Schema.Record(Schema.String, Schema.Finite),
  reason: Schema.Literal("remove_INBOX_keep_UNREAD"),
  threadId: Schema.String,
});
const sweep = Schema.Struct({
  held: Schema.Record(Schema.String, Schema.String),
  limit: Schema.Int,
  tokens: Schema.Array(Schema.String),
});
const messageState = Schema.Struct({
  audit: Schema.Array(
    Schema.Struct({
      ...intent.fields,
      outcome: Schema.Literals(["verified", "uncertain", "absent"]),
    })
  ),
  binding: Schema.String,
  pending: Schema.Array(intent),
  shadow: sweep,
  write: sweep,
});
export type MessageState = typeof messageState.Type;
export type MessageIntent = typeof intent.Type;

export const emptySweep = {
  held: {},
  limit: 0,
  tokens: [],
} satisfies typeof sweep.Type;

const emptyState: WorkerState = {
  audit: [],
  binding: null,
  dryCursor: null,
  evaluationCursor: null,
  pending: [],
  writeCursor: null,
};

export const workerStore = (stateDir: string, healthDir = stateDir) => {
  const statePath = path.join(stateDir, "worker.json");
  const messagePath = path.join(stateDir, "executor-messages.json");
  const healthPath = path.join(healthDir, "health.json");
  const atomic = (file: string, data: unknown) =>
    io(() => {
      const dir = path.dirname(file);
      const temporary = `${file}.next`;
      const fd = openSync(temporary, "w", 0o600);
      try {
        writeFileSync(fd, JSON.stringify(data));
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      renameSync(temporary, file);
      const directory = openSync(dir, "r");
      try {
        fsyncSync(directory);
      } finally {
        closeSync(directory);
      }
    });
  return {
    health: io(() => {
      const data = parseFile(healthPath);
      return data === undefined
        ? null
        : Schema.decodeUnknownSync(healthSchema)(data);
    }),
    messages: io(() => {
      const data = parseFile(messagePath);
      return data === undefined
        ? null
        : Schema.decodeUnknownSync(messageState)(data);
    }),
    save: (state: WorkerState) => atomic(statePath, state),
    saveHealth: (health: Health) =>
      io(() => mkdirSync(healthDir, { mode: 0o700, recursive: true })).pipe(
        Effect.andThen(atomic(healthPath, health))
      ),
    saveMessages: (state: MessageState) => atomic(messagePath, state),
    state: io(() => {
      const data = parseFile(statePath);
      return data === undefined
        ? emptyState
        : Schema.decodeUnknownSync(stateSchema)(data);
    }),
  };
};
