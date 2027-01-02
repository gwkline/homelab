import { MachinesRpcs } from "@homelab/api/machines";
import { Layer } from "effect";
import { UiRpc } from "effect/ui";

import { MachineReads } from "./machine-reads.ts";

export class GetMachineFleet extends UiRpc.QueryService<GetMachineFleet>()(
  "machines/GetMachineFleet",
  {
    client: MachineReads,
    group: MachinesRpcs,
    refetchInterval: "15 seconds",
    staleTime: "15 seconds",
    tag: "GetMachineFleetSnapshot",
  }
) {}

export const GetMachineFleetLayer = GetMachineFleet.layer.pipe(
  Layer.provide(MachineReads.layer)
);
