import { MachinesRpcs } from "@homelab/api/machines";
import { UiRpc } from "effect/ui";

import { MachinesClient } from "../client.ts";

// The whole live table as one query entry: every element is the whole
// collection, UiRpc handles transport and reconnect, and persist lets a
// reload render the last state from local storage while the stream
// reopens.
export class WatchMachines extends UiRpc.StreamService<WatchMachines>()(
  "machines/WatchMachines",
  {
    client: MachinesClient,
    group: MachinesRpcs,
    idleTimeToLive: "30 seconds",
    persist: true,
    tag: "WatchMachines",
  }
) {}

export const WatchMachinesLayer = WatchMachines.layer;
