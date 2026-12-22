import { ActionRpcs } from "@homelab/api/actions";
import { RpcClientError } from "effect/rpc";
import { UiRpc } from "effect/ui";

import { ActionClient } from "../actions-client.ts";

export class ListHermesRuns extends UiRpc.QueryService<ListHermesRuns>()(
  "actions/ListHermesRuns",
  {
    client: ActionClient,
    clientError: RpcClientError.RpcClientError,
    group: ActionRpcs,
    idleTimeToLive: "0 seconds",
    persist: false,
    refetchInterval: "30 seconds",
    staleTime: "0 seconds",
    tag: "ListHermesRuns",
  }
) {}
