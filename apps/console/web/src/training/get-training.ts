import { ModelsRpcs } from "@homelab/api/models";
import { UiRpc } from "effect/ui";

import { ModelsClient } from "./training-client.ts";

export class GetTraining extends UiRpc.QueryService<GetTraining>()(
  "models/Training",
  {
    args: {},
    client: ModelsClient,
    group: ModelsRpcs,
    idleTimeToLive: "0 seconds",
    persist: false,
    refetchInterval: "30 seconds",
    request: () => ({}),
    staleTime: "0 seconds",
    tag: "GetTraining",
  }
) {}
