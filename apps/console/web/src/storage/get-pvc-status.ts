import { ActionRpcs, PvcLookup } from "@homelab/api/actions";
import { RpcClientError } from "effect/rpc";
import { UiRpc } from "effect/ui";

import { ActionClient } from "../actions-client.ts";

export class GetPvcStatus extends UiRpc.QueryService<GetPvcStatus>()(
  "actions/GetPvcStatus",
  {
    args: PvcLookup.fields,
    client: ActionClient,
    clientError: RpcClientError.RpcClientError,
    group: ActionRpcs,
    refetchInterval: "15 seconds",
    request: (payload) => ({ payload }),
    staleTime: "0 seconds",
    tag: "GetPvcStatus",
  }
) {}
