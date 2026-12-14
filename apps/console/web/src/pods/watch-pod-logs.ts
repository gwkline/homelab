import { PodLogsRpcs } from "@homelab/api/pod-logs";
import { UiRpc } from "effect/ui";

import { PodLogsClient } from "./pod-logs-client.ts";

export class WatchPodLogs extends UiRpc.StreamService<WatchPodLogs>()(
  "machines/WatchPodLogs",
  {
    client: PodLogsClient,
    group: PodLogsRpcs,
    idleTimeToLive: "0 seconds",
    persist: false,
    tag: "WatchPodLogs",
  }
) {}

export const WatchPodLogsLayer = WatchPodLogs.layer;
