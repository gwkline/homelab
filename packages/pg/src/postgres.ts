import { Context } from "effect";
import type { Effect } from "effect";
import type { SqlClient } from "effect/sql";

import type { PostgresError } from "./errors.ts";
import { applyTransaction } from "./transaction.ts";

// The service later packages use: the SQL client plus the transaction
// helpers that must share it. The raw SqlClient is also provided by the
// layer so query modules can use tagged templates directly.
export interface PostgresShape {
  readonly sql: SqlClient.SqlClient;
  readonly transaction: <A, E, R>(
    effect: Effect.Effect<A, E, R>
  ) => Effect.Effect<A, E | PostgresError, R>;
  readonly afterCommit: <R>(
    effect: Effect.Effect<void, never, R>
  ) => Effect.Effect<void, never, R>;
}

export class Postgres extends Context.Service<Postgres, PostgresShape>()(
  "homelab/Postgres"
) {}

export const makePostgres = (sql: SqlClient.SqlClient): PostgresShape => ({
  afterCommit: (effect) => sql.afterCommit(effect),
  sql,
  transaction: (effect) => applyTransaction(sql, effect),
});
