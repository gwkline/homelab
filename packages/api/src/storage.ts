import { SeriesPoint } from "@homelab/domain/series";
import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";

export const StorageValue = Schema.Union([
  Schema.TaggedStruct("observed", { value: Schema.Finite }),
  Schema.TaggedStruct("missing", {}),
  Schema.TaggedStruct("failed", {}),
]);
export type StorageValue = typeof StorageValue.Type;

export const StorageObservation = Schema.Struct({
  available: StorageValue,
  capacity: StorageValue,
  growthBytes24h: StorageValue,
  lastObservedAt: StorageValue,
  node: Schema.NullOr(Schema.String),
  used: StorageValue,
});
export type StorageObservation = typeof StorageObservation.Type;

export const StorageVolume = Schema.Struct({
  claim: Schema.String,
  namespace: Schema.String,
  observations: Schema.Array(StorageObservation),
});
export type StorageVolume = typeof StorageVolume.Type;

export const StorageSnapshot = Schema.Struct({
  queriedAt: Schema.String,
  state: Schema.Literals([
    "available",
    "denied",
    "empty",
    "failed",
    "partial",
    "unavailable",
  ]),
  volumes: Schema.Array(StorageVolume),
});
export type StorageSnapshot = typeof StorageSnapshot.Type;

export const StorageHistory = Schema.Struct({
  points: Schema.Array(SeriesPoint),
  state: Schema.Literals([
    "denied",
    "failed",
    "no-samples",
    "ok",
    "unavailable",
  ]),
});
export type StorageHistory = typeof StorageHistory.Type;

export const StorageRpcs = RpcGroup.make(
  Rpc.make("GetStorage", { success: StorageSnapshot }),
  Rpc.make("GetVolumeHistory", {
    payload: { claim: Schema.String, namespace: Schema.String },
    success: StorageHistory,
  })
);
