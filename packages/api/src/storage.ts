import { SeriesPoint } from "@homelab/domain/series";
import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";

export const StorageRange = Schema.Literals(["1h", "6h", "24h", "7d"]);
export type StorageRange = typeof StorageRange.Type;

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

export const StorageTrendSeries = Schema.Struct({
  claim: Schema.String,
  namespace: Schema.String,
  node: Schema.NullOr(Schema.String),
  points: Schema.Array(SeriesPoint),
});
export type StorageTrendSeries = typeof StorageTrendSeries.Type;

export const StorageTrends = Schema.Struct({
  queriedAt: Schema.String,
  range: StorageRange,
  series: Schema.Array(StorageTrendSeries),
  state: Schema.Literals([
    "available",
    "denied",
    "empty",
    "failed",
    "partial",
    "unavailable",
  ]),
});
export type StorageTrends = typeof StorageTrends.Type;

export const StorageRpcs = RpcGroup.make(
  Rpc.make("GetStorage", { success: StorageSnapshot }),
  Rpc.make("GetVolumeHistory", {
    payload: {
      claim: Schema.String,
      namespace: Schema.String,
      node: Schema.optional(Schema.String),
      range: Schema.optional(StorageRange),
    },
    success: StorageHistory,
  }),
  Rpc.make("GetStorageTrends", {
    payload: { range: StorageRange },
    success: StorageTrends,
  })
);
