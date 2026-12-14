import { Layer } from "effect";

import { GetStorageTrends } from "./get-storage-trends.ts";
import { GetStorage } from "./get-storage.ts";
import { GetVolumeHistory } from "./get-volume-history.ts";

export { GetStorage } from "./get-storage.ts";
export { GetVolumeHistory } from "./get-volume-history.ts";
export { GetStorageTrends } from "./get-storage-trends.ts";

export const StorageQueries = Layer.mergeAll(
  GetStorage.layer,
  GetVolumeHistory.layer,
  GetStorageTrends.layer
);
