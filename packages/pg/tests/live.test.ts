import { Duplex } from "node:stream";

import { PgClient } from "@effect/sql-pg";
import { it } from "@effect/vitest";
import { isPostgresError } from "@homelab/pg/errors";
import { fakeLayer, fakePostgres, testConfig } from "@homelab/pg/fake";
import { layer as liveLayer } from "@homelab/pg/live";
import { Postgres } from "@homelab/pg/postgres";
import { withTransaction } from "@homelab/pg/transaction";
import { Duration, Effect } from "effect";
import { SqlClient } from "effect/sql";
import { isSqlError } from "effect/sql/SqlError";
import { assert } from "vitest";

const selectAnswer = {
  _tag: "rows",
  columns: [{ name: "seven" }],
  command: "SELECT 1",
  rows: [["7"]],
} as const;

it.effect("the live layer answers a tagged query through the pool", () => {
  const fake = fakePostgres(() => selectAnswer);
  return Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql`SELECT 7 AS seven`;
    assert.deepEqual(rows, [{ seven: "7" }]);
    assert.deepEqual(
      fake.queries().map((query) => query.text),
      ["SELECT 7 AS seven"]
    );
  }).pipe(Effect.provide(fakeLayer(fake)));
});

it.effect("the layer carries its pool size and statement deadline", () => {
  const fake = fakePostgres(() => selectAnswer);
  return Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`SELECT 7 AS seven`;
    const client = yield* PgClient.PgClient;
    const stats = yield* client.poolStats;
    assert.strictEqual(stats.max, 3);
    const [startup] = fake.startupParameters();
    assert.strictEqual(startup?.get("statement_timeout"), "2000");
    assert.strictEqual(startup?.get("application_name"), "pg-live-test");
  }).pipe(
    Effect.provide(
      fakeLayer(
        fake,
        testConfig({
          applicationName: "pg-live-test",
          maxConnections: 3,
          minConnections: 1,
          statementTimeout: Duration.seconds(2),
        })
      )
    )
  );
});

it.effect(
  "a transaction runs BEGIN, its statements and COMMIT in order",
  () => {
    const fake = fakePostgres((query) => ({
      _tag: "rows",
      columns: query.text.includes("SELECT") ? [{ name: "seven" }] : [],
      command: query.text.includes("SELECT") ? "SELECT 1" : query.text.trim(),
      rows: query.text.includes("SELECT") ? [["7"]] : [],
    }));
    return Effect.gen(function* () {
      yield* withTransaction(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`SELECT 7 AS seven`;
        })
      );
      assert.deepEqual(
        fake.queries().map((query) => query.text),
        ["BEGIN", "SELECT 7 AS seven", "COMMIT"]
      );
    }).pipe(Effect.provide(fakeLayer(fake)));
  }
);

it.effect(
  "a failed transaction rolls back and keeps the caller's error",
  () => {
    const fake = fakePostgres(() => ({
      _tag: "rows",
      columns: [],
      command: "BEGIN",
      rows: [],
    }));
    return Effect.gen(function* () {
      const error = yield* Effect.flip(
        withTransaction(Effect.fail("caller failed"))
      );
      assert.strictEqual(error, "caller failed");
      assert.deepEqual(
        fake.queries().map((query) => query.text),
        ["BEGIN", "ROLLBACK"]
      );
    }).pipe(Effect.provide(fakeLayer(fake)));
  }
);

it.effect("the Postgres service exposes the same transactional client", () => {
  const fake = fakePostgres(() => selectAnswer);
  return Effect.gen(function* () {
    const postgres = yield* Postgres;
    const rows = yield* postgres.transaction(postgres.sql`SELECT 7 AS seven`);
    assert.deepEqual(rows, [{ seven: "7" }]);
  }).pipe(Effect.provide(fakeLayer(fake)));
});

it.effect(
  "a query error is the driver's typed error, with its SQLSTATE",
  () => {
    const fake = fakePostgres(() => ({
      _tag: "error",
      code: "42P01",
      message: 'relation "missing" does not exist',
    }));
    return Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const error = yield* Effect.flip(sql`SELECT * FROM missing`);
      assert.isTrue(isSqlError(error));
      assert.strictEqual(error.reason._tag, "SqlSyntaxError");
    }).pipe(Effect.provide(fakeLayer(fake)));
  }
);

const failingTransport = (): Duplex => {
  const socket = new Duplex({ read() {}, write() {} });
  queueMicrotask(() => socket.destroy());
  return socket;
};

it.effect("a connection that cannot open is a connect error", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const error = yield* Effect.flip(sql`SELECT 7 AS seven`);
    assert.isTrue(isSqlError(error));
    assert.strictEqual(error.reason._tag, "ConnectionError");
  }).pipe(
    Effect.provide(
      liveLayer(testConfig({ maxConnections: 1 }), {
        transport: failingTransport,
      })
    )
  )
);

it.effect(
  "the transaction helper translates a driver error to its kind",
  () => {
    const fake = fakePostgres((query) =>
      query.text.includes("SELECT")
        ? { _tag: "error", code: "42P01", message: "missing relation" }
        : { _tag: "rows", columns: [], command: query.text.trim(), rows: [] }
    );
    return Effect.gen(function* () {
      const postgres = yield* Postgres;
      const error = yield* Effect.flip(
        postgres.transaction(postgres.sql`SELECT * FROM missing`)
      );
      if (isPostgresError(error)) {
        assert.strictEqual(error.kind, "query");
        assert.strictEqual(error.sqlState, "42P01");
      } else {
        assert.fail("expected a translated PostgresError");
      }
    }).pipe(Effect.provide(fakeLayer(fake)));
  }
);
