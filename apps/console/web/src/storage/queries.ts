import { Layer } from "effect";

import { GetStorage } from "./get-storage.ts";
import { GetVolumeHistory } from "./get-volume-history.ts";

export { GetStorage } from "./get-storage.ts";
export { GetVolumeHistory } from "./get-volume-history.ts";

export const StorageQueries = Layer.mergeAll(
  GetStorage.layer,
  GetVolumeHistory.layer
);
