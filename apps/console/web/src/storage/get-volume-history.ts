import { ConsoleRpcs } from "@homelab/api/console";
import { UiRpc } from "effect/ui";

import { MachinesClient } from "../client.ts";

export class GetVolumeHistory extends UiRpc.QueryService<GetVolumeHistory>()(
  "storage/GetVolumeHistory",
  {
    client: MachinesClient,
    group: ConsoleRpcs,
    refetchInterval: (_, args) => (args.claim ? "1 minute" : undefined),
    staleTime: "5 minutes",
    tag: "GetVolumeHistory",
  }
) {}
