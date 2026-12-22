// A StatefulSet as the API sends it, reduced to the fields Console
// shows. Everything the API omits with a documented default is optional
// here and defaulted after the decode; a value outside a closed set is a
// decode issue rather than a branch every page would have to handle.
import type { StatefulSet } from "@homelab/domain/statefulset";
import {
  StatefulSetPodManagementPolicy,
  StatefulSetUpdateStrategy,
} from "@homelab/domain/statefulset";
import { Effect, Schema } from "effect";

import type { KubernetesError } from "../errors.ts";
import { kubernetesError } from "../errors.ts";
import type { KindSpec } from "../registry.ts";
import { registerKind } from "../registry.ts";

// The containers whose images the detail page names. Init containers and
// containers share a shape but not an order: the projection puts the init
// containers first, because that is the order they run.
const ContainerJson = Schema.Struct({
  image: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
});

const StatefulSetJson = Schema.Struct({
  metadata: Schema.Struct({
    creationTimestamp: Schema.String,
    name: Schema.NonEmptyString,
    namespace: Schema.NonEmptyString,
    uid: Schema.optionalKey(Schema.String),
  }),
  spec: Schema.Struct({
    // The API defaults this to OrderedReady and submits it, so an absent
    // value means the API chose that policy.
    podManagementPolicy: Schema.optional(StatefulSetPodManagementPolicy),
    // The API defaults an absent replica count to one, not zero.
    replicas: Schema.optional(Schema.Natural),
    serviceName: Schema.NonEmptyString,
    template: Schema.Struct({
      spec: Schema.Struct({
        containers: Schema.NonEmptyArray(ContainerJson),
        initContainers: Schema.optional(Schema.Array(ContainerJson)),
      }),
    }),
    // The API defaults the strategy type to RollingUpdate.
    updateStrategy: Schema.optional(
      Schema.Struct({
        type: Schema.optional(StatefulSetUpdateStrategy),
      })
    ),
  }),
  // A newly created set has no status at all; every count then reads
  // zero and no revision exists yet.
  status: Schema.optional(
    Schema.Struct({
      availableReplicas: Schema.optional(Schema.Natural),
      currentReplicas: Schema.optional(Schema.Natural),
      currentRevision: Schema.optional(Schema.NonEmptyString),
      readyReplicas: Schema.optional(Schema.Natural),
      updateRevision: Schema.optional(Schema.NonEmptyString),
      updatedReplicas: Schema.optional(Schema.Natural),
    })
  ),
});

export const decodeStatefulSetJson = (
  json: unknown
): Effect.Effect<typeof StatefulSetJson.Type, KubernetesError> =>
  Schema.decodeUnknownEffect(StatefulSetJson)(json).pipe(
    Effect.mapError(() =>
      kubernetesError(
        "decode",
        "a statefulset object did not match the API contract"
      )
    )
  );

// The pure projection to Console's StatefulSet. Status counts default to
// zero because the API omits them only when they are zero; spec.replicas
// defaults to one because that is the API's own default. Revisions stay
// null until a controller has created one, which is a real absence.
export const statefulSetFromJson = (
  json: typeof StatefulSetJson.Type
): StatefulSet => {
  const status = json.status ?? {};
  const { containers, initContainers } = json.spec.template.spec;
  // The domain type is a non-empty tuple, so the first element stays
  // outside every spread: that proves a first entry remains after the
  // init containers are placed ahead of the containers they precede.
  const [firstContainer, ...otherContainers] = containers;
  const [firstInit, ...otherInitContainers] = initContainers ?? [];
  const orderedContainers: readonly [
    typeof ContainerJson.Type,
    ...(typeof ContainerJson.Type)[],
  ] =
    firstInit === undefined
      ? [firstContainer, ...otherContainers]
      : [firstInit, ...otherInitContainers, firstContainer, ...otherContainers];
  return {
    availableReplicas: status.availableReplicas ?? 0,
    containers: orderedContainers,
    created: json.metadata.creationTimestamp,
    currentReplicas: status.currentReplicas ?? 0,
    currentRevision: status.currentRevision ?? null,
    name: json.metadata.name,
    namespace: json.metadata.namespace,
    podManagementPolicy: json.spec.podManagementPolicy ?? "OrderedReady",
    readyReplicas: status.readyReplicas ?? 0,
    replicas: json.spec.replicas ?? 1,
    serviceName: json.spec.serviceName,
    ...(json.metadata.uid === undefined ? {} : { uid: json.metadata.uid }),
    updateRevision: status.updateRevision ?? null,
    updateStrategy: json.spec.updateStrategy?.type ?? "RollingUpdate",
    updatedReplicas: status.updatedReplicas ?? 0,
  };
};

// The StatefulSet kind: its own file, its own path and decoder. The watch
// machinery is shared, so this is everything adding the kind takes.
export const statefulSetSpec: KindSpec<StatefulSet> = {
  decode: (json) =>
    Effect.map(decodeStatefulSetJson(json), statefulSetFromJson),
  name: "statefulsets",
  path: "/apis/apps/v1/statefulsets",
};

registerKind(statefulSetSpec);
