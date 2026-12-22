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

export const ExternalSecretsRpcs = RpcGroup.make(
  Rpc.make("WatchExternalSecrets", {
    stream: true,
    success: ExternalSecretsWatch,
  })
);
