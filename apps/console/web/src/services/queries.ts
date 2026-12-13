import { ServicesRpcs } from "@homelab/api/services";
import { UiRpc } from "effect/ui";

import { ServicesClient } from "./services-client.ts";

export class WatchServices extends UiRpc.StreamService<WatchServices>()(
  "services/WatchServices",
  {
    client: ServicesClient,
    group: ServicesRpcs,
    idleTimeToLive: "30 seconds",
    persist: true,
    tag: "WatchServices",
  }
) {}
