import { ActionRpcs, ConsoleAction } from "@homelab/api/actions";
import { Layer } from "effect";
import { RpcClientError } from "effect/rpc";
import { UiRpc } from "effect/ui";

import { ActionClient, ActionClientLive } from "./actions-client.ts";
import { ListActionAudit } from "./list-action-audit.ts";

export class ExecuteAction extends UiRpc.CommandService<ExecuteAction>()(
  "actions/ExecuteAction",
  {
    args: { action: ConsoleAction },
    client: ActionClient,
    clientError: RpcClientError.RpcClientError,
    group: ActionRpcs,
    invalidates: () => [ListActionAudit.entry({})],
    request: ({ action }) => ({ payload: action }),
    tag: "ExecuteAction",
  }
) {}

export const ActionCommands = ExecuteAction.layer.pipe(
  Layer.provide(ActionClientLive)
);
