// The ReplicaSet kind in one file: the apps/v1 object as the API sends it,
// the decode into the domain projection, and the spec the registry serves
// through the generic list-and-watch. A kind never opens a connection.
import {
  LabelSelectorOperator,
  ReplicaSet,
  ReplicaSetCondition,
} from "@homelab/domain/replicaset";
import { Effect, Schema } from "effect";

import { kubernetesError } from "../errors.ts";
import type { KubernetesError } from "../errors.ts";
import type { KindSpec } from "../registry.ts";
import { registerKind } from "../registry.ts";

// A ReplicaSet as the API sends it, reduced to what the domain reads. The
// status counters are omitempty, so they stay optional and absent rather
// than becoming invented zeros; anything the API always writes (metadata,
// the pod template, the selector) is required, because a stripped object is
// malformed rather than a set with no pods.
const ReplicaSetJson = Schema.Struct({
  metadata: Schema.Struct({
    creationTimestamp: Schema.String,
    name: Schema.String,
    namespace: Schema.String,
    ownerReferences: Schema.optional(
      Schema.Array(
        Schema.Struct({
          controller: Schema.optional(Schema.Boolean),
          kind: Schema.String,
          name: Schema.String,
          uid: Schema.optional(Schema.String),
        })
      )
    ),
    uid: Schema.optional(Schema.String),
  }),
  spec: Schema.Struct({
    // The API defaults an absent replica count to one, not zero.
    replicas: Schema.optional(Schema.Natural),
    selector: Schema.Struct({
      // Exists and DoesNotExist carry no values, so the API omits the list;
      // matchLabels and matchExpressions are omitted when empty.
      matchExpressions: Schema.optional(
        Schema.Array(
          Schema.Struct({
            key: Schema.String,
            operator: LabelSelectorOperator,
            values: Schema.optional(Schema.Array(Schema.String)),
          })
        )
      ),
      matchLabels: Schema.optional(Schema.Record(Schema.String, Schema.String)),
    }),
    template: Schema.Struct({
      spec: Schema.Struct({
        containers: Schema.Array(Schema.Struct({ image: Schema.String })),
      }),
    }),
  }),
  // A newly created ReplicaSet has no status at all.
  status: Schema.optional(
    Schema.Struct({
      availableReplicas: Schema.optional(Schema.Natural),
      conditions: Schema.optional(Schema.Array(ReplicaSetCondition)),
      fullyLabeledReplicas: Schema.optional(Schema.Natural),
      readyReplicas: Schema.optional(Schema.Natural),
    })
  ),
});

type ApiReplicaSet = typeof ReplicaSetJson.Type;

// The controlling owner reference is the Deployment that created this
// revision; a ReplicaSet created by hand has no controller, so its owner is
// the honest null rather than the name of some non-controlling reference.
const ownerOf = (json: ApiReplicaSet) =>
  json.metadata.ownerReferences?.find((owner) => owner.controller === true);

// The pure projection from the decoded API object to the domain aggregate.
// The API's own defaults (one replica) are applied here; the omitted selector
// lists are normalized so every requirement has one shape.
const replicaSetFromJson = (json: ApiReplicaSet): ReplicaSet => {
  const status = json.status ?? {};
  const { selector } = json.spec;
  return {
    ...(status.availableReplicas === undefined
      ? {}
      : { availableReplicas: status.availableReplicas }),
    conditions: status.conditions ?? [],
    created: json.metadata.creationTimestamp,
    desiredReplicas: json.spec.replicas ?? 1,
    ...(status.fullyLabeledReplicas === undefined
      ? {}
      : { fullyLabeledReplicas: status.fullyLabeledReplicas }),
    images: json.spec.template.spec.containers.map(
      (container) => container.image
    ),
    name: json.metadata.name,
    namespace: json.metadata.namespace,
    ...(json.metadata.uid === undefined ? {} : { uid: json.metadata.uid }),
    owner: ownerOf(json)?.name ?? null,
    ownerKind: ownerOf(json)?.kind ?? null,
    ownerUid: ownerOf(json)?.uid ?? null,
    ...(status.readyReplicas === undefined
      ? {}
      : { readyReplicas: status.readyReplicas }),
    selector: {
      matchExpressions: (selector.matchExpressions ?? []).map(
        (requirement) => ({
          key: requirement.key,
          operator: requirement.operator,
          values: requirement.values ?? [],
        })
      ),
      matchLabels: selector.matchLabels ?? {},
    },
  };
};

// The boundary decode: the API contract first, then the domain schema, so an
// impossible reading becomes a typed failure instead of a value the UI would
// have to distrust.
export const decodeReplicaSet = (
  json: unknown
): Effect.Effect<ReplicaSet, KubernetesError> =>
  Effect.flatMap(
    Schema.decodeUnknownEffect(ReplicaSetJson)(json).pipe(
      Effect.mapError(() =>
        kubernetesError(
          "decode",
          "a replicaset object did not match the API contract"
        )
      )
    ),
    (api) =>
      Schema.decodeEffect(ReplicaSet)(replicaSetFromJson(api)).pipe(
        Effect.mapError(() =>
          kubernetesError(
            "decode",
            "a replicaset object carried a reading the domain cannot represent"
          )
        )
      )
  );

export const replicaSetSpec: KindSpec<ReplicaSet> = {
  decode: decodeReplicaSet,
  name: "replicasets",
  path: "/apis/apps/v1/replicasets",
};

registerKind(replicaSetSpec);
