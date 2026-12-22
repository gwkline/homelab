import { ActionRpcs } from "@homelab/api/actions";
import { RpcClientError } from "effect/rpc";
import { UiRpc } from "effect/ui";

import { ActionClient } from "../actions-client.ts";

export class GetBackupStatus extends UiRpc.QueryService<GetBackupStatus>()(
  "actions/GetBackupStatus",
  {
    args: {},
    client: ActionClient,
    clientError: RpcClientError.RpcClientError,
    group: ActionRpcs,
    refetchInterval: "15 seconds",
    request: () => ({}),
    staleTime: "0 seconds",
    tag: "GetBackupStatus",
  }
) {}
