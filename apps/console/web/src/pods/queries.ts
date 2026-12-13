import { Layer } from "effect";

import { WatchPodLayer } from "./watch-pod.ts";
import { WatchPodsLayer } from "./watch-pods.ts";

export { WatchPods } from "./watch-pods.ts";
export { WatchPod } from "./watch-pod.ts";
export const PodsQueries = Layer.mergeAll(WatchPodsLayer, WatchPodLayer);
