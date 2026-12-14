import { JobsRpcs } from "@homelab/api/jobs";
import { UiRpc } from "effect/ui";

import { JobsClient } from "./jobs-client.ts";

export class WatchBatch extends UiRpc.StreamService<WatchBatch>()(
  "jobs/WatchJobs",
  {
    client: JobsClient,
    group: JobsRpcs,
    idleTimeToLive: "30 seconds",
    persist: true,
    tag: "WatchJobs",
  }
) {}
