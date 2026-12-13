import { it } from "@effect/vitest";
import {
  fromSqlError,
  isPostgresError,
  mapSqlErrors,
  PostgresErrorKind,
} from "@homelab/pg/errors";
import { Effect, Schema } from "effect";
import {
  AuthenticationError,
  ConnectionError,
  ConstraintError,
  SqlError,
  StatementTimeoutError,
  UnknownError,
} from "effect/sql/SqlError";
import type { SqlErrorReason } from "effect/sql/SqlError";
import { assert } from "vitest";

const causeWithCode = (code: string): Error => {
  const cause = new Error("server said no");
  Object.defineProperty(cause, "code", { value: code });
  return cause;
};

const wrap = (reason: SqlErrorReason) => new SqlError({ reason });

it.effect(
  "a connection failure is connect, retryable and keeps its SQLSTATE",
  () =>
    Effect.sync(() => {
      const error = fromSqlError(
        wrap(
          new ConnectionError({
            cause: causeWithCode("08006"),
            message: "connection lost",
            operation: "connect",
          })
        )
      );
      assert.strictEqual(error.kind, "connect");
      assert.strictEqual(error.retryable, true);
      assert.strictEqual(error.sqlState, "08006");
      assert.strictEqual(error.operation, "connect");
    })
);

it.effect("an authentication failure is connect but not retryable", () =>
  Effect.sync(() => {
    const error = fromSqlError(
      wrap(
        new AuthenticationError({
          cause: new Error("bad password"),
          message: "password authentication failed",
        })
      )
    );
    assert.strictEqual(error.kind, "connect");
    assert.strictEqual(error.retryable, false);
  })
);

it.effect("a constraint violation is a query failure", () =>
  Effect.sync(() => {
    const error = fromSqlError(
      wrap(
        new ConstraintError({
          cause: causeWithCode("23503"),
          message: "foreign key violation",
        })
      )
    );
    assert.strictEqual(error.kind, "query");
    assert.strictEqual(error.sqlState, "23503");
  })
);

it.effect("a statement timeout stays a retryable query failure", () =>
  Effect.sync(() => {
    const error = fromSqlError(
      wrap(
        new StatementTimeoutError({
          cause: causeWithCode("57014"),
          message: "canceling statement due to statement timeout",
        })
      )
    );
    assert.strictEqual(error.kind, "query");
    assert.strictEqual(error.retryable, true);
  })
);

it.effect("a failure on COMMIT is a transaction failure, not a query one", () =>
  Effect.sync(() => {
    const error = fromSqlError(
      wrap(
        new UnknownError({
          cause: causeWithCode("40001"),
          message: "could not serialize access",
          operation: "COMMIT",
        })
      )
    );
    assert.strictEqual(error.kind, "transaction");
  })
);

it.effect("a caller's typed error passes through the transaction mapping", () =>
  Effect.sync(() => {
    const caller = new Error("not a SqlError");
    assert.strictEqual(mapSqlErrors(caller), caller);
  })
);

it.effect("the four kinds are distinct and closed", () =>
  Effect.sync(() => {
    assert.isTrue(Schema.is(PostgresErrorKind)("query"));
    assert.isFalse(Schema.is(PostgresErrorKind)("panic"));
    assert.deepEqual(PostgresErrorKind.literals, [
      "config",
      "connect",
      "transaction",
      "query",
    ]);
    const error = fromSqlError(
      wrap(
        new ConnectionError({
          cause: new Error("x"),
          message: "x",
        })
      )
    );
    assert.isTrue(isPostgresError(error));
    assert.isFalse(isPostgresError(new Error("x")));
  })
);
