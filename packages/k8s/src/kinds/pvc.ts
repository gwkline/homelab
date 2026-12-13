// The PersistentVolumeClaim kind in one file: the core/v1 object as the API
// sends it, the decode into the domain projection, and the spec the registry
// serves through the generic list-and-watch. A kind never opens a connection.
import {
  PersistentVolumeClaim,
  PvcAccessMode,
  PvcPhase,
  PvcVolumeMode,
} from "@homelab/domain/pvc";
import { parseMemoryQuantity } from "@homelab/domain/quantity";
import { Effect, Schema } from "effect";

import { kubernetesError } from "../errors.ts";
import type { KubernetesError } from "../errors.ts";
import type { KindSpec } from "../registry.ts";
import { registerKind } from "../registry.ts";

// A claim as the API sends it, reduced to what the domain reads. A claim the
// API accepted always has access modes and a storage request, so those are
// required; everything the API omits until a controller sets it (phase,
// capacity, bound volume, class, mode) stays optional and absent rather than
// becoming an invented zero or empty string.
const PvcJson = Schema.Struct({
  metadata: Schema.Struct({
    creationTimestamp: Schema.String,
    name: Schema.String,
    namespace: Schema.String,
  }),
  spec: Schema.Struct({
    accessModes: Schema.NonEmptyArray(PvcAccessMode),
    resources: Schema.Struct({
      requests: Schema.Struct({
        storage: Schema.String,
      }),
    }),
    // An absent class lets the cluster's default apply, while an explicit ""
    // binds without one; the two are distinct states, so neither is defaulted.
    storageClassName: Schema.optional(Schema.String),
    // An omitted volumeMode is the API's Filesystem default; the projection
    // leaves that default visibly unset instead of writing it here.
    volumeMode: Schema.optional(PvcVolumeMode),
    volumeName: Schema.optional(Schema.String),
  }),
  // A newly created PVC has no status until the controller observes it.
  status: Schema.optional(
    Schema.Struct({
      capacity: Schema.optional(
        Schema.Struct({ storage: Schema.optional(Schema.String) })
      ),
      phase: Schema.optional(PvcPhase),
    })
  ),
});

type ApiPvc = typeof PvcJson.Type;

// A malformed quantity becomes NaN, which the domain's ByteCount rejects: an
// impossible reading is a decode issue, never a zero the page would draw.
const bytesOf = (quantity: string): number => parseMemoryQuantity(quantity);

// The pure projection from the decoded API object to the domain aggregate.
// Every optional field is spread in only when the API carried it, because an
// absent reading must stay absent rather than turn into undefined-with-a-key.
const pvcFromJson = (json: ApiPvc): PersistentVolumeClaim => {
  const capacity = json.status?.capacity?.storage;
  const phase = json.status?.phase;
  return {
    accessModes: json.spec.accessModes,
    ...(capacity === undefined ? {} : { capacityBytes: bytesOf(capacity) }),
    created: json.metadata.creationTimestamp,
    name: json.metadata.name,
    namespace: json.metadata.namespace,
    ...(phase === undefined ? {} : { phase }),
    requestedBytes: bytesOf(json.spec.resources.requests.storage),
    ...(json.spec.storageClassName === undefined
      ? {}
      : { storageClass: json.spec.storageClassName }),
    ...(json.spec.volumeMode === undefined
      ? {}
      : { volumeMode: json.spec.volumeMode }),
    ...(json.spec.volumeName === undefined
      ? {}
      : { volumeName: json.spec.volumeName }),
  };
};

// The boundary decode: the API contract first, then the domain schema, so an
// impossible reading becomes a typed failure instead of a value the UI would
// have to distrust.
export const decodePvc = (
  json: unknown
): Effect.Effect<PersistentVolumeClaim, KubernetesError> =>
  Effect.flatMap(
    Schema.decodeUnknownEffect(PvcJson)(json).pipe(
      Effect.mapError(() =>
        kubernetesError(
          "decode",
          "a persistent volume claim object did not match the API contract"
        )
      )
    ),
    (api) =>
      Schema.decodeEffect(PersistentVolumeClaim)(pvcFromJson(api)).pipe(
        Effect.mapError(() =>
          kubernetesError(
            "decode",
            "a persistent volume claim carried a reading the domain cannot represent"
          )
        )
      )
  );

export const pvcSpec: KindSpec<PersistentVolumeClaim> = {
  decode: decodePvc,
  name: "persistentvolumeclaims",
  path: "/api/v1/persistentvolumeclaims",
};

registerKind(pvcSpec);
