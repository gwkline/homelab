import { randomUUID } from "node:crypto";
import { open, readFile, rename, rm } from "node:fs/promises";
import path from "node:path";

import { Effect, Schema, Semaphore } from "effect";

import { PersistenceError } from "./errors.ts";
import { PersonalTask } from "./types.ts";

const Records = Schema.Struct({
  tasks: Schema.Array(PersonalTask),
  version: Schema.Literal(1),
});
const decodeRecords = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Records)
);
const encodeRecords = Schema.encodeEffect(Schema.fromJsonString(Records));

export interface Persistence {
  readonly lock: Semaphore.Semaphore;
  readonly read: Effect.Effect<readonly PersonalTask[], PersistenceError>;
  readonly write: (
    tasks: readonly PersonalTask[]
  ) => Effect.Effect<void, PersistenceError>;
}

export const memoryPersistence = (): Persistence => {
  let tasks: readonly PersonalTask[] = [];
  return {
    lock: Semaphore.makeUnsafe(1),
    read: Effect.sync(() => tasks),
    write: (next) =>
      Effect.sync(() => {
        tasks = structuredClone(next);
      }),
  };
};

// @effect-diagnostics-next-line asyncFunction:off -- Node filesystem adapter
const readSnapshot = async (filePath: string) => {
  // slop: only a missing snapshot is treated as empty
  try {
    return await readFile(filePath, "utf-8");
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "ENOENT"
    ) {
      return null;
    }
    // slop: Effect.tryPromise maps all remaining IO failures
    throw error;
  }
};

// @effect-diagnostics-next-line asyncFunction:off -- Node filesystem adapter
const writeSnapshot = async (filePath: string, contents: string) => {
  const temporary = `${filePath}.${randomUUID()}.tmp`;
  const file = await open(temporary, "wx", 0o600);
  // slop: remove the temporary file when replacement fails
  try {
    // slop: close the file before replacement
    try {
      await file.writeFile(contents);
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(temporary, filePath);
    const directory = await open(path.dirname(filePath), "r");
    // slop: close the directory after syncing its entry
    try {
      await directory.sync();
    } finally {
      await directory.close();
    }
  } finally {
    await rm(temporary, { force: true });
  }
};

const fileLock = Semaphore.makeUnsafe(1);

export const filePersistence = (filePath: string): Persistence => {
  const resolved = path.resolve(filePath);
  const failure = () => new PersistenceError();
  return {
    lock: fileLock,
    read: Effect.tryPromise({
      catch: failure,
      try: () => readSnapshot(resolved),
    }).pipe(
      Effect.flatMap((contents) =>
        contents === null
          ? Effect.succeed([])
          : decodeRecords(contents).pipe(
              Effect.map((records) => records.tasks),
              Effect.mapError(failure)
            )
      )
    ),
    write: (tasks) =>
      encodeRecords({ tasks, version: 1 }).pipe(
        Effect.mapError(failure),
        Effect.flatMap((contents) =>
          Effect.tryPromise({
            catch: failure,
            try: () => writeSnapshot(resolved, contents),
          })
        )
      ),
  };
};
