import { ConsoleRpcs } from "@homelab/api/console";
import { UiRpc } from "effect/ui";

import { MachinesClient } from "../client.ts";

export class GetStorage extends UiRpc.QueryService<GetStorage>()(
  "storage/GetStorage",
  {
    client: MachinesClient,
    group: ConsoleRpcs,
    staleTime: "30 seconds",
    tag: "GetStorage",
  }
) {}
