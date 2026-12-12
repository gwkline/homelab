// The PersistentVolume kind: the API server's object decoded into the
// domain's PersistentVolume (DM-13), registered so the shared list-and-watch
// serves it. Every closed set comes from the domain schema itself, so the
// boundary and the domain cannot disagree about what a volume may say.
import {
  PersistentVolume,
  PersistentVolumeAccessMode,
  PersistentVolumeMode,
  PersistentVolumePhase,
  PersistentVolumeReclaimPolicy,
} from "@homelab/domain/pv";
import { parseMemoryQuantity } from "@homelab/domain/quantity";
import { Effect, Schema } from "effect";

import { kubernetesError } from "../errors.ts";
import type { KubernetesError } from "../errors.ts";
import type { KindSpec } from "../registry.ts";
import { registerKind } from "../registry.ts";

// The API's volume, reduced to what the domain reads. capacity.storage is the
// one required reading: a volume with no size is malformed, not a zero the
// page could draw. status.phase is required too because the domain has no
// "unset" phase to fall back to, while the reclaim policy and volume mode are
// optional exactly where the API applies its own defaults.
const PersistentVolumeJson = Schema.Struct({
  metadata: Schema.Struct({
    creationTimestamp: Schema.String,
    name: Schema.String,
  }),
  spec: Schema.Struct({
    accessModes: Schema.Array(PersistentVolumeAccessMode),
    capacity: Schema.Struct({ storage: Schema.String }),
    claimRef: Schema.optional(
      Schema.Struct({
        name: Schema.String,
        namespace: Schema.String,
      })
    ),
    // The API omits the policy on a statically created volume; Retain is what
    // its absence means, applied below rather than left as a missing field.
    persistentVolumeReclaimPolicy: Schema.optional(
      PersistentVolumeReclaimPolicy
    ),
    // The API omits a classless volume's name (or writes the empty string);
    // both spellings mean the volume has no class of its own.
    storageClassName: Schema.optional(Schema.String),
    volumeMode: Schema.optional(PersistentVolumeMode),
  }),
  status: Schema.Struct({
    phase: PersistentVolumePhase,
  }),
});

type ApiPersistentVolume = typeof PersistentVolumeJson.Type;

// The pure projection from the API's volume to the domain's. The two API
// defaults become the values the server itself would have written, an empty
// class collapses to null because the domain has no separate "classless"
// spelling, and an unbound volume carries no claim.
const persistentVolumeFromJson = (
  json: ApiPersistentVolume
): PersistentVolume => ({
  accessModes: json.spec.accessModes,
  capacityBytes: parseMemoryQuantity(json.spec.capacity.storage),
  claim: json.spec.claimRef ?? null,
  created: json.metadata.creationTimestamp,
  name: json.metadata.name,
  phase: json.status.phase,
  reclaimPolicy: json.spec.persistentVolumeReclaimPolicy ?? "Retain",
  storageClass:
    json.spec.storageClassName === undefined ||
    json.spec.storageClassName === ""
      ? null
      : json.spec.storageClassName,
  volumeMode: json.spec.volumeMode ?? "Filesystem",
});

// One volume object becomes a domain PersistentVolume, or a typed failure the
// watch skips and logs. The second decode is what turns an impossible storage
// quantity (NaN) into an issue instead of a number the UI would distrust.
export const decodePersistentVolume = (
  json: unknown
): Effect.Effect<PersistentVolume, KubernetesError> =>
  Effect.flatMap(
    Schema.decodeUnknownEffect(PersistentVolumeJson)(json).pipe(
      Effect.mapError(() =>
        kubernetesError(
          "decode",
          "a persistent volume object did not match the API contract"
        )
      )
    ),
    (api) =>
      Schema.decodeEffect(PersistentVolume)(persistentVolumeFromJson(api)).pipe(
        Effect.mapError(() =>
          kubernetesError(
            "decode",
            "a persistent volume carried a reading the domain cannot represent"
          )
        )
      )
  );

export const persistentVolumeSpec: KindSpec<PersistentVolume> = {
  decode: decodePersistentVolume,
  name: "persistentvolumes",
  path: "/api/v1/persistentvolumes",
};

registerKind(persistentVolumeSpec);
