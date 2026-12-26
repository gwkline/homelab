import { ModelsRpcs } from "@homelab/api/models";
import { UiRpc } from "effect/ui";

import { ModelsClient } from "./training-client.ts";

export class ListModels extends UiRpc.QueryService<ListModels>()(
  "models/List",
  {
    args: {},
    client: ModelsClient,
    group: ModelsRpcs,
    idleTimeToLive: "0 seconds",
    persist: false,
    request: () => ({}),
    staleTime: "0 seconds",
    tag: "ListModels",
  }
) {}
