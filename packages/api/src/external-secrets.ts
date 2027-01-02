import {
  ExternalSecretHealth,
  SecretStoreHealth,
} from "@homelab/domain/external-secrets";
import { DateTime, Option, Schema } from "effect";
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

const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const Timestamp = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u),
  // An impossible date parses, as a later one.
  Schema.makeFilter((value) =>
    Option.exists(
      DateTime.make(value),
      (date) => DateTime.formatIso(date) === value
    )
  )
);

// Counts only, so the browser never receives resource or store identifiers.
export const CredentialSync = Schema.Struct({
  failing: Count,
  lastSuccessAt: Schema.NullOr(Timestamp),
  lastUpdatedAt: Schema.NullOr(Timestamp),
  observed: Count,
  reasons: Schema.Array(
    Schema.Struct({
      count: Count,
      reason: ExternalSecretHealth.fields.reason,
    })
  ),
  status: WatchStatus,
  unknown: Count,
}).check(
  Schema.makeFilter(
    ({ failing, lastUpdatedAt, observed, reasons, status, unknown }) =>
      failing + unknown <= observed &&
      reasons.every(({ count }) => count > 0) &&
      reasons.reduce((total, { count }) => total + count, 0) === failing &&
      (status !== "live" || lastUpdatedAt !== null)
  )
);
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
