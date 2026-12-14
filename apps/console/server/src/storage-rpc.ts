import { LocalDiskRpcs } from "@homelab/api/local-disk";
import { StorageRpcs } from "@homelab/api/storage";
import { Effect, Layer } from "effect";

import type { LocalDiskSource } from "./local-disk-source.ts";
import { LocalDiskCollectorSource } from "./local-disk-source.ts";
import { getStorageSnapshot, getVolumeHistory } from "./storage-data.ts";
import { getStorageTrends } from "./storage-trends.ts";

export const StorageRpcHandlers = Layer.mergeAll(
  StorageRpcs.toLayerHandler(
    "GetStorage",
    Effect.succeed(() => getStorageSnapshot())
  ),
  StorageRpcs.toLayerHandler(
    "GetVolumeHistory",
    Effect.succeed(
      ({
        claim,
        namespace,
        node,
        range,
      }: {
        readonly claim: string;
        readonly namespace: string;
        readonly node?: string | undefined;
        readonly range?: "1h" | "6h" | "24h" | "7d" | undefined;
      }) => getVolumeHistory(namespace, claim, range, node)
    )
  ),
  StorageRpcs.toLayerHandler(
    "GetStorageTrends",
    Effect.succeed(
      ({ range }: { readonly range: "1h" | "6h" | "24h" | "7d" }) =>
        getStorageTrends(range)
    )
  )
);

export const localDiskRpcHandlers = (
  source: LocalDiskSource = LocalDiskCollectorSource
) =>
  LocalDiskRpcs.toLayerHandler(
    "GetLocalDiskInventory",
    Effect.succeed(
      ({ range }: { readonly range: "1h" | "6h" | "24h" | "7d" }) =>
        source(range)
    )
  );
