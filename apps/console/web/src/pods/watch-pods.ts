import { MachinesRpcs } from "@homelab/api/machines";
import { UiRpc } from "effect/ui";

import { MachinesClient } from "../client.ts";

export class WatchPods extends UiRpc.StreamService<WatchPods>()(
  "machines/WatchPods",
  {
    client: MachinesClient,
    group: MachinesRpcs,
    idleTimeToLive: "30 seconds",
    persist: true,
    tag: "WatchPods",
  }
) {}

export const WatchPodsLayer = WatchPods.layer;
