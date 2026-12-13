import { EventsRpcs } from "@homelab/api/events";
import { UiRpc } from "effect/ui";

import { EventsClient } from "./events-client.ts";

export class WatchEvents extends UiRpc.StreamService<WatchEvents>()(
  "events/WatchEvents",
  {
    client: EventsClient,
    group: EventsRpcs,
    idleTimeToLive: "30 seconds",
    persist: true,
    tag: "WatchEvents",
  }
) {}
