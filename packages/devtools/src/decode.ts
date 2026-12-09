import { Effect, Schema } from "effect";

import { devToolsError } from "./errors.ts";
import type { DevToolsError } from "./errors.ts";
import type { PodView, ServiceView } from "./source.ts";

// The Kubernetes objects the dev-tools boundary reads, reduced to the fields
// readiness needs. Everything optional is something the API may omit; the
// view gives it a truthful empty value rather than inventing a reading.
const ServiceJson = Schema.Struct({
  spec: Schema.Struct({
    ports: Schema.optional(
      Schema.Array(Schema.Struct({ port: Schema.Finite }))
    ),
    selector: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  }),
});

const PodJson = Schema.Struct({
  metadata: Schema.Struct({
    labels: Schema.optional(Schema.Record(Schema.String, Schema.String)),
    namespace: Schema.optional(Schema.String),
  }),
  status: Schema.Struct({
    conditions: Schema.optional(
      Schema.Array(
        Schema.Struct({
          status: Schema.Literals(["True", "False", "Unknown"]),
          type: Schema.String,
        })
      )
    ),
  }),
});

const PodListJson = Schema.Struct({
  items: Schema.Array(PodJson),
});

const IngressJson = Schema.Struct({
  status: Schema.optional(
    Schema.Struct({
      loadBalancer: Schema.optional(
        Schema.Struct({
          ingress: Schema.optional(
            Schema.Array(
              Schema.Struct({ hostname: Schema.optional(Schema.String) })
            )
          ),
        })
      ),
    })
  ),
});

export const serviceView = (json: typeof ServiceJson.Type): ServiceView => ({
  ports: (json.spec.ports ?? []).map((port) => port.port),
  selector: json.spec.selector ?? {},
});

export const podViews = (json: typeof PodListJson.Type): readonly PodView[] =>
  json.items.map((pod) => ({
    labels: pod.metadata.labels ?? {},
    namespace: pod.metadata.namespace ?? null,
    ready: (pod.status.conditions ?? []).some(
      (condition) => condition.type === "Ready" && condition.status === "True"
    ),
  }));

// The status hostname is the fully qualified Ingress address; the suffix
// discovery needs is everything after the first label.
export const ingressHostname = (json: typeof IngressJson.Type): string | null =>
  json.status?.loadBalancer?.ingress?.[0]?.hostname ?? null;

export const decodeService = (
  json: unknown
): Effect.Effect<ServiceView, DevToolsError> =>
  Schema.decodeUnknownEffect(ServiceJson)(json).pipe(
    Effect.mapBoth({
      onFailure: () =>
        devToolsError(
          "decode",
          "a service object did not match the API contract"
        ),
      onSuccess: serviceView,
    })
  );

export const decodePods = (
  json: unknown
): Effect.Effect<readonly PodView[], DevToolsError> =>
  Schema.decodeUnknownEffect(PodListJson)(json).pipe(
    Effect.mapBoth({
      onFailure: () =>
        devToolsError("decode", "the pod list did not match the API contract"),
      onSuccess: podViews,
    })
  );

export const decodeIngressHostname = (
  json: unknown
): Effect.Effect<string | null, DevToolsError> =>
  Schema.decodeUnknownEffect(IngressJson)(json).pipe(
    Effect.mapBoth({
      onFailure: () =>
        devToolsError(
          "decode",
          "an ingress object did not match the API contract"
        ),
      onSuccess: ingressHostname,
    })
  );
