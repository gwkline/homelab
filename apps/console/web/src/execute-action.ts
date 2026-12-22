import { ActionRpcs, ConsoleAction } from "@homelab/api/actions";
import { Layer } from "effect";
import { RpcClientError } from "effect/rpc";
import { UiRpc } from "effect/ui";

import { ActionClient, ActionClientLive } from "./actions-client.ts";
import { GetDeployerStatus } from "./get-deployer-status.ts";
import { ListActionAudit } from "./list-action-audit.ts";

export class ExecuteAction extends UiRpc.CommandService<ExecuteAction>()(
  "actions/ExecuteAction",
  {
    args: { action: ConsoleAction },
    client: ActionClient,
    clientError: RpcClientError.RpcClientError,
    group: ActionRpcs,
    invalidates: ({ action }) => {
      const audit = ListActionAudit.entry({});
      if (action._tag === "RollbackApp") {
        const { name, namespace } = action.target;
        return [
          audit,
          GetDeployerStatus.entry({
            app: { kind: action.kind, name, namespace },
          }),
        ];
      }
      if (action._tag === "PauseDeployer" || action._tag === "ResumeDeployer") {
        return [audit, GetDeployerStatus.entry({})];
      }
      return [audit];
    },
    request: ({ action }) => ({ payload: action }),
    tag: "ExecuteAction",
  }
) {}

export const ActionCommands = ExecuteAction.layer.pipe(
  Layer.provide(ActionClientLive)
);
