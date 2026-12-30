import {
  ExternalSecretHealth,
  SecretStoreHealth,
} from "@homelab/domain/external-secrets";
import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";

import { WatchStatus } from "./live.ts";

const source = <A extends Schema.Top>(item: A) =>
  Schema.Struct({
    lastUpdatedAt: Schema.NullOr(Schema.String),
    rows: Schema.Array(item),
    status: WatchStatus,
  });

const ExternalSecretsWatch = Schema.Struct({
  secrets: source(ExternalSecretHealth),
  stores: source(SecretStoreHealth),
});
export type ExternalSecretsWatch = typeof ExternalSecretsWatch.Type;

// Counts only, so the browser never receives resource or store identifiers.
export const CredentialSync = Schema.Struct({
  failing: Schema.Int,
  lastSuccessAt: Schema.NullOr(Schema.String),
  lastUpdatedAt: Schema.NullOr(Schema.String),
  observed: Schema.Int,
  reasons: Schema.Array(
    Schema.Struct({
      count: Schema.Int,
      reason: ExternalSecretHealth.fields.reason,
    })
  ),
  status: WatchStatus,
  unknown: Schema.Int,
});
export type CredentialSync = typeof CredentialSync.Type;

export const ExternalSecretsRpcs = RpcGroup.make(
  Rpc.make("WatchCredentialSync", {
    stream: true,
    success: CredentialSync,
  }),
  Rpc.make("WatchExternalSecrets", {
    stream: true,
    success: ExternalSecretsWatch,
  })
);
