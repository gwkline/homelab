import { RefreshInterval } from "@homelab/domain/external-secrets";
import type {
  ExternalSecretHealth,
  SecretStoreHealth,
} from "@homelab/domain/external-secrets";
import { DateTime, Effect, Option, Predicate, Schema } from "effect";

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
    name: Schema.NonEmptyString,
    namespace: Schema.NonEmptyString,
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
const text = (value: unknown) => (Predicate.isString(value) ? value : "");

// The API server writes RFC 3339; the parser reads much more, such as hour 24.
const RFC_3339 =
  /^(?<day>\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/u;

// The parser rolls February 30th over into March.
const isTimestamp = (time: string) => {
  const day = RFC_3339.exec(time)?.groups?.["day"];
  return Option.exists(DateTime.make(day ?? ""), (date) =>
    DateTime.formatIso(date).startsWith(day ?? "")
  );
};

// Year 1 is the controller's "never".
const refreshedAt = (time: string | null | undefined) =>
  Option.getOrNull(
    Option.filter(
      Option.map(parseTime(time), DateTime.formatIso),
      (iso) => /^(?!0001)\d{4}-/u.test(iso) && isTimestamp(text(time))
    )
  );

const Identity = Schema.Struct({
  metadata: Schema.Record(Schema.String, Schema.Unknown),
});

// A resource that does not decode still exists: dropping it would report
// fewer resources and clear an active failure.
const undecodable = (json: unknown): ExternalSecretHealth => {
  const metadata: Readonly<Record<string, unknown>> = Option.match(
    Schema.decodeUnknownOption(Identity)(json),
    { onNone: () => ({}), onSome: (identity) => identity.metadata }
  );
  const uid = text(metadata["uid"]);
  const name = text(metadata["name"]);
  const namespace = text(metadata["namespace"]);
  return {
    condition: "unknown",
    lastSync: null,
    // "#" is in no Kubernetes name, so a placeholder matches no real row.
    name: name && namespace ? name : `#${uid}`,
    namespace,
    reason: null,
    refreshInterval: null,
    refreshPolicy: "Periodic",
    store: null,
    uid,
  };
};

export const externalSecretsApi = "/apis/external-secrets.io/v1";
export const externalSecretSpec: KindSpec<ExternalSecretHealth> = {
  decode: (json) =>
    Schema.decodeUnknownEffect(Sync)(json).pipe(
      Effect.map(({ metadata, spec, status }): ExternalSecretHealth => {
        const interval = Schema.decodeUnknownOption(RefreshInterval)(
          spec?.refreshInterval ?? "1h"
        );
        const ref = spec?.secretStoreRef;
        return {
          ...metadata,
          ...health(status),
          lastSync: refreshedAt(status?.refreshTime),
          refreshInterval: interval._tag === "Some" ? interval.value : null,
          refreshPolicy: spec?.refreshPolicy ?? "Periodic",
          store: ref?.name
            ? { kind: ref.kind ?? "SecretStore", name: ref.name }
            : null,
        };
      }),
      Effect.catchTag("SchemaError", () =>
        Effect.as(
          Effect.logWarning(
            "counting an undecodable ExternalSecret as unknown"
          ),
          undecodable(json)
        )
      )
    ),
  name: "externalsecrets",
  path: `${externalSecretsApi}/externalsecrets`,
  readable: (json) => Option.isSome(Schema.decodeUnknownOption(Sync)(json)),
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
