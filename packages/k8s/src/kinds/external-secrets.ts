import { RefreshInterval } from "@homelab/domain/external-secrets";
import type {
  ExternalSecretHealth,
  SecretStoreHealth,
} from "@homelab/domain/external-secrets";
import { Effect, Schema } from "effect";

import { kubernetesError } from "../errors.ts";
import { registerKind } from "../registry.ts";
import type { KindSpec } from "../registry.ts";

const Status = Schema.Struct({
  conditions: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        reason: Schema.optionalKey(Schema.String),
        status: Schema.String,
        type: Schema.String,
      })
    )
  ),
  refreshTime: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
const Store = Schema.Struct({
  metadata: Schema.Struct({ name: Schema.String }),
  status: Schema.optionalKey(Status),
});
const Sync = Schema.Struct({
  metadata: Schema.Struct({
    name: Schema.String,
    namespace: Schema.String,
    uid: Schema.String,
  }),
  spec: Schema.optionalKey(
    Schema.Struct({
      refreshInterval: Schema.optionalKey(Schema.String),
      refreshPolicy: Schema.optionalKey(
        Schema.Literals(["CreatedOnce", "OnChange", "Periodic"])
      ),
      secretStoreRef: Schema.optionalKey(
        Schema.Struct({
          kind: Schema.optionalKey(
            Schema.Literals(["ClusterSecretStore", "SecretStore"])
          ),
          name: Schema.optionalKey(Schema.String),
        })
      ),
    })
  ),
  status: Schema.optionalKey(Status),
});

const health = (
  status: typeof Status.Type | undefined
): Omit<SecretStoreHealth, "name"> => {
  const ready = status?.conditions?.find((item) => item.type === "Ready");
  if (ready?.status === "True") {
    return { condition: "ready", reason: null };
  }
  const reason = ready?.reason;
  return {
    condition: ready?.status === "False" ? "failed" : "unknown",
    reason:
      reason === "SecretSyncedError" ||
      reason === "InvalidProviderConfig" ||
      reason === "ValidationFailed"
        ? reason
        : null,
  };
};

const invalid = () =>
  kubernetesError("decode", "invalid External Secrets resource");

const parseTime = Schema.decodeUnknownOption(Schema.DateTimeUtcFromString);

export const externalSecretsApi = "/apis/external-secrets.io/v1";
export const externalSecretSpec: KindSpec<ExternalSecretHealth> = {
  decode: (json) =>
    Schema.decodeUnknownEffect(Sync)(json).pipe(
      Effect.mapError(invalid),
      Effect.map(({ metadata, spec, status }) => {
        const interval = Schema.decodeUnknownOption(RefreshInterval)(
          spec?.refreshInterval ?? "1h"
        );
        const ref = spec?.secretStoreRef;
        const time = status?.refreshTime ?? "";
        return {
          ...metadata,
          ...health(status),
          lastSync:
            parseTime(time)._tag === "Some" && !time.startsWith("0001-")
              ? time
              : null,
          refreshInterval: interval._tag === "Some" ? interval.value : null,
          refreshPolicy: spec?.refreshPolicy ?? "Periodic",
          store: ref?.name
            ? { kind: ref.kind ?? "SecretStore", name: ref.name }
            : null,
        };
      })
    ),
  name: "externalsecrets",
  path: `${externalSecretsApi}/externalsecrets`,
};

export const clusterSecretStoreSpec: KindSpec<SecretStoreHealth> = {
  decode: (json) =>
    Schema.decodeUnknownEffect(Store)(json).pipe(
      Effect.mapError(invalid),
      Effect.map(({ metadata, status }) => ({
        name: metadata.name,
        ...health(status),
      }))
    ),
  name: "clustersecretstores",
  path: `${externalSecretsApi}/clustersecretstores`,
  pollInterval: "30 seconds",
};

registerKind(externalSecretSpec);
registerKind(clusterSecretStoreSpec);
