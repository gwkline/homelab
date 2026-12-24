import { AskRpcs } from "@homelab/api/ask";
import { RpcClientError } from "effect/rpc";
import { UiRpc } from "effect/ui";

import { AskClient } from "./ask-client.ts";

export class AskModels extends UiRpc.QueryService<AskModels>()(
  "ask/AskModels",
  {
    args: {},
    client: AskClient,
    clientError: RpcClientError.RpcClientError,
    group: AskRpcs,
    idleTimeToLive: "0 seconds",
    persist: false,
    refetchInterval: "15 seconds",
    request: () => ({}),
    staleTime: "0 seconds",
    tag: "AskModels",
  }
) {}
