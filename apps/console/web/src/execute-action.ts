import { ActionRpcs, ConsoleAction } from "@homelab/api/actions";
import { Layer } from "effect";
import { RpcClientError } from "effect/rpc";
import { UiRpc } from "effect/ui";

import { ActionClient, ActionClientLive } from "./actions-client.ts";
import { GetDeployerStatus } from "./get-deployer-status.ts";
import { ListActionAudit } from "./list-action-audit.ts";
import { GetBackupStatus } from "./storage/get-backup-status.ts";
import { GetPvcStatus } from "./storage/get-pvc-status.ts";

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
      if (action._tag === "ExpandPvc") {
        const { name, namespace } = action.target;
        return [audit, GetPvcStatus.entry({ name, namespace })];
      }
      if (
        action._tag === "TriggerBackup" ||
        action._tag === "RunRestoreDrill" ||
        action._tag === "CleanupPvc"
      ) {
        return [audit, GetBackupStatus.entry({})];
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
