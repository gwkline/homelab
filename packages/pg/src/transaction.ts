import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { isSqlError } from "effect/sql/SqlError";

import { fromSqlError } from "./errors.ts";
import type { PostgresError } from "./errors.ts";

// One transaction on one reserved connection. Effect's client already sends
// BEGIN and COMMIT/ROLLBACK on the transaction's own connection, so callers
// cannot accidentally split a transaction across pool checkouts.
export const applyTransaction = <A, E, R>(
  sql: SqlClient.SqlClient,
  effect: Effect.Effect<A, E, R>
): Effect.Effect<A, E | PostgresError, R> =>
  Effect.catchIf(sql.withTransaction(effect), isSqlError, (error) =>
    Effect.fail(fromSqlError(error))
  );

// The same helper for code that already has a client in context. The
// transaction is outer-most; nesting it opens a savepoint.
export const withTransaction = <A, E, R>(
  effect: Effect.Effect<A, E, R>
): Effect.Effect<A, E | PostgresError, R | SqlClient.SqlClient> =>
  Effect.flatMap(SqlClient.SqlClient, (sql) => applyTransaction(sql, effect));

// Work that only makes sense once the transaction committed: waking a
// worker, invalidating a cache. Effect discards these on rollback.
export const afterCommit = <R>(
  effect: Effect.Effect<void, never, R>
): Effect.Effect<void, never, R | SqlClient.SqlClient> =>
  Effect.flatMap(SqlClient.SqlClient, (sql) => sql.afterCommit(effect));
