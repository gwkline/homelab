import type { Duplex } from "node:stream";
import type { ConnectionOptions } from "node:tls";

import { PgClient } from "@effect/sql-pg";
import { Duration, Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";

import type { PgConfig } from "./config.ts";
import { pgConfig } from "./config.ts";
import { Postgres, makePostgres } from "./postgres.ts";

// Tests and embedded callers can supply the transport; production leaves it
// out and the driver opens a TCP socket from the URL.
export interface PgLayerOptions {
  /** TLS material, such as a private CA; replaces the config's `ssl` flag. */
  readonly tls?: ConnectionOptions | undefined;
  readonly transport?: (() => Duplex) | undefined;
}

const poolConfig = (config: PgConfig, options: PgLayerOptions) => ({
  acquireTimeout: config.acquireTimeout,
  applicationName: config.applicationName,
  connectTimeout: config.connectTimeout,
  idleTimeout: config.idleTimeout,
  maxConnections: config.maxConnections,
  minConnections: config.minConnections,
  multiplex: config.multiplex,
  ssl: options.tls ?? config.ssl,
  // The server enforces the statement deadline, so a request that already
  // timed out on our side stops consuming the database.
  startupParameters: {
    statement_timeout: String(Duration.toMillis(config.statementTimeout)),
  },
  url: config.url,
  ...(options.transport === undefined ? {} : { stream: options.transport }),
});

// Builds one pool and both service surfaces over it. The client layer is
// captured once so the memo map builds a single pool, not one per service.
export const layer = (config: PgConfig, options: PgLayerOptions = {}) => {
  const client = PgClient.layer(poolConfig(config, options));
  const service = Layer.effect(
    Postgres,
    Effect.map(SqlClient.SqlClient, makePostgres)
  ).pipe(Layer.provide(client));
  return Layer.merge(client, service);
};

// Builds the same layer from the process environment instead of a config
// value. Apps that define their own config pass it to `layer` instead.
export const layerConfig = (options: PgLayerOptions = {}) =>
  Layer.unwrap(Effect.map(pgConfig, (config) => layer(config, options)));
