import { stat } from "node:fs/promises";
import sqlite, { DatabaseSync } from "node:sqlite";

import { Context, Data, Effect, Layer, Predicate } from "effect";

export interface AgentStateMetadata {
  readonly ctimeNs: bigint;
  readonly dev: bigint;
  readonly ino: bigint;
  readonly isFile: boolean;
  readonly mtimeNs: bigint;
  readonly size: bigint;
}

export class AgentStateNativeError extends Data.TaggedError(
  "AgentStateNativeError"
)<{
  readonly code: string | number | undefined;
}> {}

export interface AgentStateOperations {
  readonly backup: (
    from: string,
    to: string
  ) => Effect.Effect<void, AgentStateNativeError>;
  readonly stat: (
    file: string
  ) => Effect.Effect<AgentStateMetadata, AgentStateNativeError>;
}

export const AgentStateIO = Context.Service<AgentStateOperations>(
  "@homelab/t3code/AgentStateIO"
);

const sqliteError = (cause: unknown) =>
  new AgentStateNativeError({
    code:
      Predicate.hasProperty(cause, "errcode") &&
      typeof cause.errcode === "number"
        ? cause.errcode % 256
        : undefined,
  });

export const AgentStateIOLive = Layer.succeed(AgentStateIO, {
  backup: (from, to) =>
    Effect.acquireUseRelease(
      Effect.try({
        catch: sqliteError,
        try: () => new DatabaseSync(from, { readOnly: true }),
      }),
      (database) =>
        Effect.try({
          catch: sqliteError,
          // Probe through the connection: Node's backup can report SQLITE_OK
          // instead of SQLITE_BUSY on a source locked by a rollback writer.
          try: () => database.prepare("PRAGMA schema_version").get(),
        }).pipe(
          Effect.andThen(
            Effect.tryPromise({
              catch: sqliteError,
              try: () => sqlite.backup(database, to),
            })
          ),
          Effect.asVoid
        ),
      (database) =>
        Effect.try({
          catch: sqliteError,
          try: () => database.close(),
        })
    ).pipe(Effect.uninterruptible),
  stat: (file) =>
    Effect.tryPromise({
      catch: (cause) =>
        new AgentStateNativeError({
          code:
            Predicate.hasProperty(cause, "code") &&
            typeof cause.code === "string"
              ? cause.code
              : undefined,
        }),
      try: () => stat(file, { bigint: true }),
    }).pipe(
      Effect.map((info) => ({
        ctimeNs: info.ctimeNs,
        dev: info.dev,
        ino: info.ino,
        isFile: info.isFile(),
        mtimeNs: info.mtimeNs,
        size: info.size,
      }))
    ),
});
