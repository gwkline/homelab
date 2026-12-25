import { DEFAULT_PG_CONFIG, validateConfig } from "@homelab/pg/config";
import { layer } from "@homelab/pg/live";
import { Duration, Effect, Redacted } from "effect";

export interface SqlLayerOptions {
  readonly applicationName: string;
  readonly max: number;
  readonly statementTimeoutMs: number;
  readonly url: string;
}

// The layer's explicit `ssl` setting outranks the URL, so `sslmode` has to be
// carried over for a URL that asks for TLS to keep getting it.
const wantsTls = (url: string): boolean => {
  const mode = URL.parse(url)?.searchParams.get("sslmode") ?? "disable";
  return mode !== "disable";
};

/** The service's Effect SQL client over one pool. */
export const sqlLayer = (options: SqlLayerOptions) =>
  validateConfig({
    ...DEFAULT_PG_CONFIG,
    applicationName: options.applicationName,
    maxConnections: options.max,
    ssl: wantsTls(options.url),
    statementTimeout: Duration.millis(options.statementTimeoutMs),
    url: Redacted.make(options.url),
  }).pipe(Effect.map((config) => layer(config)));
