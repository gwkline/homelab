import { LocalDiskRpcs } from "@homelab/api/local-disk";
import { UiRpc } from "effect/ui";

import { LocalDiskClient } from "./local-disk-client.ts";

export class GetLocalDiskInventory extends UiRpc.QueryService<GetLocalDiskInventory>()(
  "storage/GetLocalDiskInventory",
  {
    client: LocalDiskClient,
    group: LocalDiskRpcs,
    staleTime: "30 seconds",
    tag: "GetLocalDiskInventory",
  }
) {}
