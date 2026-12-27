import { MachinesRpcs } from "@homelab/api/machines";
import { UiRpc } from "effect/ui";

import { MachinesClient } from "../client.ts";

export class GetMachineFleet extends UiRpc.QueryService<GetMachineFleet>()(
  "machines/GetMachineFleet",
  {
    client: MachinesClient,
    group: MachinesRpcs,
    refetchInterval: "15 seconds",
    staleTime: "15 seconds",
    tag: "GetMachineFleetSnapshot",
  }
) {}

export const GetMachineFleetLayer = GetMachineFleet.layer;
