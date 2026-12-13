import { StorageRpcs } from "@homelab/api/storage";
import { Effect, Layer } from "effect";

import { getStorageSnapshot, getVolumeHistory } from "./storage-data.ts";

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
      }: {
        readonly claim: string;
        readonly namespace: string;
      }) => getVolumeHistory(namespace, claim)
    )
  )
);
