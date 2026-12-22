import { Schema } from "effect";

const Condition = Schema.Literals(["ready", "failed", "unknown"]);

const Health = {
  condition: Condition,
  name: Schema.String,
  reason: Schema.NullOr(
    Schema.Literals([
      "SecretSyncedError",
      "InvalidProviderConfig",
      "ValidationFailed",
    ])
  ),
};

export const ExternalSecretHealth = Schema.Struct({
  ...Health,
  lastSync: Schema.NullOr(Schema.String),
  namespace: Schema.String,
  refreshInterval: Schema.NullOr(Schema.String),
  refreshPolicy: Schema.Literals(["CreatedOnce", "OnChange", "Periodic"]),
  store: Schema.NullOr(
    Schema.Struct({
      kind: Schema.Literals(["ClusterSecretStore", "SecretStore"]),
      name: Schema.String,
    })
  ),
  uid: Schema.String,
});
export type ExternalSecretHealth = typeof ExternalSecretHealth.Type;

export const SecretStoreHealth = Schema.Struct(Health);
export type SecretStoreHealth = typeof SecretStoreHealth.Type;

export const RefreshInterval = Schema.String.check(
  Schema.isPattern(
    /^\+?(?:0|(?:(?:\d+(?:\.\d*)?|\.\d+)(?:ns|us|µs|μs|ms|s|m|h))+)$/u
  )
);
const parseInterval = Schema.decodeUnknownOption(RefreshInterval);
export const allowsManualRefresh = (policy: unknown, interval: unknown) =>
  policy === "OnChange" ||
  ((policy === "Periodic" || policy === undefined) &&
    (interval === undefined ||
      (parseInterval(interval)._tag === "Some" &&
        /[1-9]/u.test(String(interval)))));
