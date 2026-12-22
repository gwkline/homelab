import { ActionRpcs } from "@homelab/api/actions";
import { Layer } from "effect";
import { RpcClientError } from "effect/rpc";
import { UiRpc } from "effect/ui";

import { ActionClient, ActionClientLive } from "./actions-client.ts";

export class CanExecuteActions extends UiRpc.QueryService<CanExecuteActions>()(
  "actions/CanExecuteActions",
  {
    client: ActionClient,
    clientError: RpcClientError.RpcClientError,
    group: ActionRpcs,
    staleTime: "30 seconds",
    tag: "CanExecuteActions",
  }
) {}

export const ActionQueries = CanExecuteActions.layer.pipe(
  Layer.provide(ActionClientLive)
);
