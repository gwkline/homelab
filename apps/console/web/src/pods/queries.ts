import { Layer } from "effect";

import { EventsClientLive } from "../events/events-client.ts";
import { WatchEvents } from "../events/queries.ts";
import { WatchPodLayer } from "./watch-pod.ts";
import { WatchPodsLayer } from "./watch-pods.ts";

export { WatchPods } from "./watch-pods.ts";
export { WatchPod } from "./watch-pod.ts";
export const PodsQueries = Layer.mergeAll(
  WatchPodsLayer,
  WatchPodLayer,
  WatchEvents.layer.pipe(Layer.provide(EventsClientLive))
);
