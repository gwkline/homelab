import { MachinesRpcs } from "@homelab/api/machines";
import { UiRpc } from "effect/ui";

import { MachinesClient } from "../client.ts";

// One machine's load for the detail header and charts.
export class GetMachineLoad extends UiRpc.QueryService<GetMachineLoad>()(
  "machines/GetMachineLoad",
  {
    client: MachinesClient,
    group: MachinesRpcs,
    refetchInterval: "30 seconds",
    staleTime: "30 seconds",
    tag: "GetMachineLoad",
  }
) {}

export const GetMachineLoadLayer = GetMachineLoad.layer;
