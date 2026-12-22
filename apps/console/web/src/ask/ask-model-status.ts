import { AskRpcs } from "@homelab/api/ask";
import { RpcClientError } from "effect/rpc";
import { UiRpc } from "effect/ui";

import { AskClient } from "./ask-client.ts";

export class AskModelStatus extends UiRpc.QueryService<AskModelStatus>()(
  "ask/AskModelStatus",
  {
    args: {},
    client: AskClient,
    clientError: RpcClientError.RpcClientError,
    group: AskRpcs,
    idleTimeToLive: "0 seconds",
    persist: false,
    request: () => ({}),
    staleTime: "0 seconds",
    tag: "AskModelStatus",
  }
) {}
