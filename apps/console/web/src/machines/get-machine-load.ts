import { MachinesRpcs } from "@homelab/api/machines";
import { Layer } from "effect";
import { UiRpc } from "effect/ui";

import { MachineReads } from "./machine-reads.ts";

// One machine's load for the detail header and charts.
export class GetMachineLoad extends UiRpc.QueryService<GetMachineLoad>()(
  "machines/GetMachineLoad",
  {
    client: MachineReads,
    group: MachinesRpcs,
    refetchInterval: "30 seconds",
    staleTime: "30 seconds",
    tag: "GetMachineLoad",
  }
) {}

export const GetMachineLoadLayer = GetMachineLoad.layer.pipe(
  Layer.provide(MachineReads.layer)
);
