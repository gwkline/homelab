import { Layer } from "effect";

import { WatchPodsLayer } from "./watch-pods.ts";

export { WatchPods } from "./watch-pods.ts";
export const PodsQueries = Layer.mergeAll(WatchPodsLayer);
