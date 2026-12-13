import { WorkloadsRpcs } from "@homelab/api/workloads";
import { UiRpc } from "effect/ui";

import { WorkloadsClient } from "./workloads-client.ts";

export class WatchWorkloads extends UiRpc.StreamService<WatchWorkloads>()(
  "workloads/WatchWorkloads",
  {
    client: WorkloadsClient,
    group: WorkloadsRpcs,
    idleTimeToLive: "30 seconds",
    persist: true,
    tag: "WatchWorkloads",
  }
) {}
export { WorkloadsClientLive } from "./workloads-client.ts";
