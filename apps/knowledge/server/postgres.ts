import { readFileSync } from "node:fs";
import type { ConnectionOptions } from "node:tls";

import { DEFAULT_PG_CONFIG, validateConfig } from "@homelab/pg/config";
import { postgresError } from "@homelab/pg/errors";
import { layer } from "@homelab/pg/live";
import { Duration, Effect, Redacted } from "effect";
import type { ManagedRuntime } from "effect";
import { SqlClient } from "effect/sql";

export type SqlQuery = (
  text: string,
  params?: readonly unknown[]
) => Effect.Effect<readonly Record<string, unknown>[], unknown>;

export const sqlQuery =
  (
    runtime: ManagedRuntime.ManagedRuntime<SqlClient.SqlClient, unknown>
  ): SqlQuery =>
  (text, params) =>
    Effect.gen(function* query() {
      const context = yield* runtime.contextEffect;
      const sql = yield* SqlClient.SqlClient.pipe(Effect.provide(context));
      return yield* sql.unsafe<Record<string, unknown>>(text, params);
    });

export interface SqlLayerOptions {
  readonly applicationName: string;
  readonly max: number;
  readonly statementTimeoutMs: number;
  readonly url: string;
}

// The layer's explicit `ssl` setting outranks the URL, so the URL's TLS
// parameters are read here, the way `pg` reads them for the service's own pool.
const tlsFromUrl = (url: string): ConnectionOptions | null => {
  const params = URL.parse(url)?.searchParams;
  const mode = params?.get("sslmode") ?? null;
  const ssl = params?.get("ssl");
  const sslEnabled = ssl === "true" || ssl === "1";
  const fileAt = (name: string): string | undefined => {
    const path = params?.get(name);
    return path ? readFileSync(path, "utf-8") : undefined;
  };
  const ca = fileAt("sslrootcert");
  const cert = fileAt("sslcert");
  const key = fileAt("sslkey");
  const files = {
    ...(ca === undefined ? {} : { ca }),
    ...(cert === undefined ? {} : { cert }),
    ...(key === undefined ? {} : { key }),
  };
  return mode === "disable" ||
    (mode === null && !sslEnabled && Object.keys(files).length === 0)
    ? null
    : files;
};

/** The service's Effect SQL client over one pool. */
export const sqlLayer = (options: SqlLayerOptions) =>
  Effect.gen(function* buildSqlLayer() {
    const tls = yield* Effect.try({
      catch: (cause) =>
        postgresError(
          "config",
          cause instanceof Error ? cause.message : String(cause)
        ),
      try: () => tlsFromUrl(options.url),
    });
    const config = yield* validateConfig({
      ...DEFAULT_PG_CONFIG,
      applicationName: options.applicationName,
      maxConnections: options.max,
      ssl: tls !== null,
      statementTimeout: Duration.millis(options.statementTimeoutMs),
      url: Redacted.make(options.url),
    });
    return layer(config, tls === null ? {} : { tls });
  });
