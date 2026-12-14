import { MachinesRpcs } from "@homelab/api/machines";
import { UiRpc } from "effect/ui";

import { MachinesClient } from "../client.ts";

export class WatchPodLogs extends UiRpc.StreamService<WatchPodLogs>()(
  "machines/WatchPodLogs",
  {
    client: MachinesClient,
    group: MachinesRpcs,
    idleTimeToLive: "0 seconds",
    persist: false,
    tag: "WatchPodLogs",
  }
) {}

export const WatchPodLogsLayer = WatchPodLogs.layer;
