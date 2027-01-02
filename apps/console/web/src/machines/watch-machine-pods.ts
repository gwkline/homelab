import { MachinesRpcs } from "@homelab/api/machines";
import { Layer } from "effect";
import { UiRpc } from "effect/ui";

import { MachineReads } from "./machine-reads.ts";

// The pods on one machine, same shape: whole-list elements.
export class WatchMachinePods extends UiRpc.StreamService<WatchMachinePods>()(
  "machines/WatchMachinePods",
  {
    client: MachineReads,
    group: MachinesRpcs,
    idleTimeToLive: "30 seconds",
    persist: true,
    tag: "WatchMachinePods",
  }
) {}

export const WatchMachinePodsLayer = WatchMachinePods.layer.pipe(
  Layer.provide(MachineReads.layer)
);
