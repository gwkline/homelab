import { MachinesRpcs } from "@homelab/api/machines";
import { UiRpc } from "effect/ui";

import { MachinesClient } from "../client.ts";

// The pods on one machine, same shape: whole-list elements.
export class WatchMachinePods extends UiRpc.StreamService<WatchMachinePods>()(
  "machines/WatchMachinePods",
  {
    client: MachinesClient,
    group: MachinesRpcs,
    idleTimeToLive: "30 seconds",
    persist: true,
    tag: "WatchMachinePods",
  }
) {}

export const WatchMachinePodsLayer = WatchMachinePods.layer;
