import { ConsoleRpcs } from "@homelab/api/console";
import { UiRpc } from "effect/ui";

import { MachinesClient } from "../client.ts";

export class GetStorageTrends extends UiRpc.QueryService<GetStorageTrends>()(
  "storage/GetStorageTrends",
  {
    client: MachinesClient,
    group: ConsoleRpcs,
    refetchInterval: "1 minute",
    staleTime: "5 minutes",
    tag: "GetStorageTrends",
  }
) {}
