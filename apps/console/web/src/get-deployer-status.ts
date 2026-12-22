import { ActionRpcs, DeployerApp } from "@homelab/api/actions";
import { Layer, Schema } from "effect";
import { RpcClientError } from "effect/rpc";
import { UiRpc } from "effect/ui";

import { ActionClient, ActionClientLive } from "./actions-client.ts";

export class GetDeployerStatus extends UiRpc.QueryService<GetDeployerStatus>()(
  "actions/GetDeployerStatus",
  {
    args: { app: Schema.optionalKey(DeployerApp) },
    client: ActionClient,
    clientError: RpcClientError.RpcClientError,
    group: ActionRpcs,
    refetchInterval: "15 seconds",
    request: (payload) => ({ payload }),
    staleTime: "0 seconds",
    tag: "GetDeployerStatus",
  }
) {}

export const DeployerQueries = GetDeployerStatus.layer.pipe(
  Layer.provide(ActionClientLive)
);
