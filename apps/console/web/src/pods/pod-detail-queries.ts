import { Layer } from "effect";

import { EventsClientLive } from "../events/events-client.ts";
import { WatchEvents } from "../events/queries.ts";
import { PodLogsClientLive } from "./pod-logs-client.ts";
import { WatchPodLogsLayer } from "./watch-pod-logs.ts";
import { WatchPodLayer } from "./watch-pod.ts";

export { WatchPod } from "./watch-pod.ts";

// This detail-only stream stack stays with the lazy Pod route.
export const PodDetailQueries = Layer.mergeAll(
  WatchPodLogsLayer.pipe(Layer.provide(PodLogsClientLive)),
  WatchPodLayer,
  WatchEvents.layer.pipe(Layer.provide(EventsClientLive))
);
