import { MachinesRpcs } from "@homelab/api/machines";
import { UiRpc } from "effect/ui";

import { MachinesClient } from "../client.ts";

export class WatchPod extends UiRpc.StreamService<WatchPod>()(
  "machines/WatchPod",
  {
    client: MachinesClient,
    group: MachinesRpcs,
    idleTimeToLive: "30 seconds",
    persist: true,
    tag: "WatchPod",
  }
) {}

export const WatchPodLayer = WatchPod.layer;
