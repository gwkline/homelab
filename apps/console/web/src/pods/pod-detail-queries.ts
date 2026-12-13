import { Layer } from "effect";

import { EventsClientLive } from "../events/events-client.ts";
import { WatchEvents } from "../events/queries.ts";
import { WatchPodLayer } from "./watch-pod.ts";

export { WatchPod } from "./watch-pod.ts";

// This detail-only stream stack stays with the lazy Pod route.
export const PodDetailQueries = Layer.mergeAll(
  WatchPodLayer,
  WatchEvents.layer.pipe(Layer.provide(EventsClientLive))
);
