import { randomUUID } from "node:crypto";

import { Effect } from "effect";

import { sqlQuery } from "../../server/postgres.ts";
import { makeTestSql } from "../live-fixtures.ts";

export const hasLiveDb = Boolean(process.env["DATABASE_URL"]);

export const queryDatabase = async (url: string, text: string) => {
  const runtime = await makeTestSql(url);
  try {
    return await Effect.runPromise(sqlQuery(runtime)(text));
  } finally {
    await runtime.dispose();
  }
};

/** Runs `fn` against a new, empty database that is dropped afterwards. */
export const withFreshDatabase = async (
  fn: (url: string) => Promise<void>
): Promise<void> => {
  const url = new URL(process.env["DATABASE_URL"] ?? "");
  const admin = await makeTestSql(url.toString());
  const query = sqlQuery(admin);
  const name = `knowledge_test_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  try {
    await Effect.runPromise(query(`CREATE DATABASE ${name}`));
    try {
      url.pathname = `/${name}`;
      await fn(url.toString());
    } finally {
      // Let Postgres wait for closing pool connections rather than kill them.
      await Effect.runPromise(query(`DROP DATABASE ${name}`));
    }
  } finally {
    await admin.dispose();
  }
};
