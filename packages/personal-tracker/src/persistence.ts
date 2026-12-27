import { randomUUID } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";

import { Effect, Predicate, Ref, Schema } from "effect";

import { TrackerStorageError } from "./errors.ts";
import { NonBlank, TrackerItem } from "./types.ts";

const Snapshot = Schema.Struct({
  items: Schema.Array(TrackerItem),
  owner: NonBlank,
  version: Schema.Literal(1),
});

const SnapshotJson = Schema.fromJsonString(Snapshot);
type Snapshot = typeof Snapshot.Type;

export interface Persistence {
  readonly load: Effect.Effect<Snapshot, TrackerStorageError>;
  readonly save: (
    snapshot: Snapshot
  ) => Effect.Effect<void, TrackerStorageError>;
}

const emptySnapshot = (owner: string): Snapshot => ({
  items: [],
  owner,
  version: 1,
});

export const inMemory = Effect.fnUntraced(function* (
  owner: string
): Effect.fn.Return<Persistence> {
  const state = yield* Ref.make(emptySnapshot(owner));
  return {
    load: Ref.get(state).pipe(
      Effect.map((snapshot) => structuredClone(snapshot))
    ),
    save: (snapshot) => Ref.set(state, structuredClone(snapshot)),
  };
});

const isMissing = (cause: unknown) =>
  Predicate.hasProperty(cause, "code") && cause.code === "ENOENT";

const readSnapshot = (path: string, owner: string) =>
  Effect.tryPromise({
    catch: (cause) => (isMissing(cause) ? "missing" : "unavailable"),
    try: () => readFile(path, "utf-8"),
  }).pipe(
    Effect.matchEffect({
      onFailure: (reason) =>
        reason === "missing"
          ? Effect.succeed(emptySnapshot(owner))
          : Effect.fail(new TrackerStorageError()),
      onSuccess: (json) =>
        Schema.decodeEffect(SnapshotJson)(json).pipe(
          Effect.mapError(() => new TrackerStorageError())
        ),
    })
  );

const replaceFile = (path: string, content: string) => {
  const temporary = `${path}.${randomUUID()}.tmp`;
  return Effect.tryPromise({
    catch: () => new TrackerStorageError(),
    try: () =>
      writeFile(temporary, content, { flag: "wx", flush: true, mode: 0o600 }),
  }).pipe(
    Effect.andThen(
      Effect.tryPromise({
        catch: () => new TrackerStorageError(),
        try: () => rename(temporary, path),
      })
    ),
    Effect.onError(() =>
      Effect.tryPromise({
        catch: () => new TrackerStorageError(),
        try: () => rm(temporary, { force: true }),
      }).pipe(Effect.ignore)
    ),
    Effect.uninterruptible
  );
};

export const filePersistence = (owner: string, path: string): Persistence => ({
  load: readSnapshot(path, owner),
  save: (snapshot) =>
    Schema.encodeEffect(SnapshotJson)(snapshot).pipe(
      Effect.mapError(() => new TrackerStorageError()),
      Effect.flatMap((content) => replaceFile(path, content))
    ),
});
