import { ServicesRpcs } from "@homelab/api/services";
import { UiRpc } from "effect/ui";

import { ServicesClient } from "../services-client.ts";

export class WatchOverviewServices extends UiRpc.StreamService<WatchOverviewServices>()(
  "overview/WatchServices",
  {
    client: ServicesClient,
    group: ServicesRpcs,
    idleTimeToLive: "30 seconds",
    persist: true,
    tag: "WatchServices",
  }
) {}

export const WatchOverviewServicesLayer = WatchOverviewServices.layer;
