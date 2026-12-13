import { Data, Schema } from "effect";
import { isSqlError } from "effect/sql/SqlError";
import type { SqlError } from "effect/sql/SqlError";

// Every failure the Postgres boundary can surface. Kinds stay distinct:
// "config" is a setting the process cannot run with, "connect" is a
// connection or authentication problem, "transaction" is a failed
// BEGIN/COMMIT/ROLLBACK, and "query" is everything the server rejected.
// The retryable flag is the driver's own classification, not a guess.
export const PostgresErrorKind = Schema.Literals([
  "config",
  "connect",
  "transaction",
  "query",
]);
export type PostgresErrorKind = typeof PostgresErrorKind.Type;

export class PostgresError extends Data.TaggedError("PostgresError")<{
  readonly kind: PostgresErrorKind;
  readonly message: string;
  readonly retryable: boolean;
  readonly operation: string | null;
  readonly sqlState: string | null;
}> {}

export const postgresError = (
  kind: PostgresErrorKind,
  message: string,
  options: {
    readonly retryable?: boolean;
    readonly operation?: string | null;
    readonly sqlState?: string | null;
  } = {}
): PostgresError =>
  new PostgresError({
    kind,
    message,
    operation: options.operation ?? null,
    retryable: options.retryable ?? false,
    sqlState: options.sqlState ?? null,
  });

const isTransactionOperation = (operation: string): boolean =>
  /^(?:BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE)/iu.test(operation);

// Errors raised around BEGIN/COMMIT/ROLLBACK are transaction failures even
// though the driver reports the same reason classes as for a statement.
const kindOf = (error: SqlError): PostgresErrorKind => {
  if (
    error.reason.operation !== undefined &&
    isTransactionOperation(error.reason.operation)
  ) {
    return "transaction";
  }
  switch (error.reason._tag) {
    case "ConnectionError":
    case "AuthenticationError":
    case "AuthorizationError": {
      return "connect";
    }
    default: {
      return "query";
    }
  }
};

// SQLSTATE lives on the original cause the driver attached; PostgreSQL puts
// it on `code`. A driver without one leaves the field absent rather than
// inventing a value.
const sqlStateOf = (cause: unknown): string | null => {
  if (
    typeof cause === "object" &&
    cause !== null &&
    "code" in cause &&
    typeof cause.code === "string"
  ) {
    return cause.code;
  }
  return null;
};

export const fromSqlError = (error: SqlError): PostgresError =>
  new PostgresError({
    kind: kindOf(error),
    message: error.message,
    operation: error.reason.operation ?? null,
    retryable: error.isRetryable,
    sqlState: sqlStateOf(error.reason.cause),
  });

export const isPostgresError = (value: unknown): value is PostgresError =>
  typeof value === "object" &&
  value !== null &&
  "_tag" in value &&
  value._tag === "PostgresError";

// A transaction helper sees both its own failures and the effect's. Only the
// driver's SqlError is translated; the caller's typed error passes through.
export const mapSqlErrors = <E>(error: E): E | PostgresError =>
  isSqlError(error) ? fromSqlError(error) : error;
