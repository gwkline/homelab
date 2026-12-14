import { SeriesPoint } from "@homelab/domain/series";
import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";

import { StorageRange } from "./storage.ts";

export const LocalDiskMeasurement = Schema.Struct({
  capacityBytes: Schema.NullOr(Schema.Finite),
  complete: Schema.Boolean,
  freeBytes: Schema.NullOr(Schema.Finite),
  id: Schema.String,
  kind: Schema.Literals(["filesystem", "directory", "worktree"]),
  label: Schema.String,
  samples: Schema.Array(SeriesPoint),
  usedBytes: Schema.NullOr(Schema.Finite),
});
export type LocalDiskMeasurement = typeof LocalDiskMeasurement.Type;

export const LocalDiskInventory = Schema.Struct({
  measurements: Schema.Array(LocalDiskMeasurement),
  observedAt: Schema.NullOr(Schema.String),
  physicalDevices: Schema.Literal("unsupported"),
  state: Schema.Literals([
    "unconfigured",
    "available",
    "empty",
    "partial",
    "unavailable",
    "failed",
  ]),
});
export type LocalDiskInventory = typeof LocalDiskInventory.Type;

export const LocalDiskRpcs = RpcGroup.make(
  Rpc.make("GetLocalDiskInventory", {
    payload: { range: StorageRange },
    success: LocalDiskInventory,
  })
);
