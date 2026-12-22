import { Context, Schema } from "effect";
import { Rpc, RpcGroup, RpcMiddleware } from "effect/rpc";

import { ActionError } from "./action-error.ts";

export { ActionError } from "./action-error.ts";

const Name = Schema.String.check(
  Schema.isMaxLength(253),
  Schema.isPattern(/^[a-z0-9](?:[-.a-z0-9]*[a-z0-9])?$/u)
);

export const ActionTarget = Schema.Struct({
  name: Name,
  namespace: Name,
  uid: Schema.String.check(Schema.isPattern(/^[a-z0-9-]{1,100}$/u)),
});
export type ActionTarget = typeof ActionTarget.Type;

const Controller = Schema.Literals(["Deployment", "StatefulSet"]);
const Revision = Schema.String.check(Schema.isPattern(/^[0-9a-f]{40}$/u));
const RollbackRevision = Schema.Struct({
  at: Schema.String,
  revision: Revision,
});
export const DeployerApp = Schema.Struct({
  kind: Controller,
  name: Name,
  namespace: Name,
});
export type DeployerApp = typeof DeployerApp.Type;
export const RollbackRequest = Schema.Struct({
  app: Schema.Struct({ ...DeployerApp.fields, uid: ActionTarget.fields.uid }),
  id: Schema.String,
  previous: RollbackRevision,
});
export const RollbackOutcome = Schema.Struct({
  id: Schema.String,
  message: Schema.String,
  state: Schema.Literals(["applied", "failed"]),
});
const DeployerStatus = Schema.Struct({
  app: Schema.NullOr(
    Schema.Struct({
      previous: Schema.NullOr(RollbackRevision),
      revision: Revision,
      syncedAt: Schema.NullOr(Schema.String),
      uid: ActionTarget.fields.uid,
    })
  ),
  queuePending: Schema.NullOr(Schema.Boolean),
  rollback: Schema.NullOr(
    Schema.Struct({
      message: Schema.String,
      revision: Revision,
      state: Schema.Literals(["pending", "applied", "failed"]),
    })
  ),
  schedule: Schema.NullOr(
    Schema.Struct({
      active: Schema.Boolean,
      paused: Schema.Boolean,
      target: ActionTarget,
    })
  ),
});
export type DeployerStatus = typeof DeployerStatus.Type;
const common = {
  confirmation: Schema.Union([Schema.Literal(true), Name]),
  target: ActionTarget,
};

export const ConsoleAction = Schema.TaggedUnion({
  DeletePod: common,
  PauseDeployer: common,
  Restart: { ...common, kind: Controller },
  ResumeDeployer: common,
  ResumeSchedule: common,
  RetryJob: common,
  RollbackApp: { ...common, kind: Controller, previous: RollbackRevision },
  RunSchedule: common,
  Scale: {
    ...common,
    kind: Controller,
    replicas: Schema.Natural.check(Schema.isLessThanOrEqualTo(2_147_483_647)),
  },
  SuspendSchedule: common,
});
export type ConsoleAction = typeof ConsoleAction.Type;

export const ActionActor = Context.Service<"console/ActionActor", string>(
  "console/ActionActor"
);

export class ActionCaller extends RpcMiddleware.Service<
  ActionCaller,
  { provides: typeof ActionActor.Identifier }
>()("console/ActionCaller", { error: ActionError }) {}

export const AuditEntry = Schema.Struct({
  action: Schema.Literals([
    "DeletePod",
    "PauseDeployer",
    "Restart",
    "ResumeDeployer",
    "ResumeSchedule",
    "RetryJob",
    "RollbackApp",
    "RunSchedule",
    "Scale",
    "SuspendSchedule",
  ]),
  actor: Schema.String,
  at: Schema.String,
  id: Schema.String,
  phase: Schema.Literals(["requested", "succeeded", "failed", "unknown"]),
  replicas: Schema.optionalKey(Schema.Natural),
  revision: Schema.optionalKey(Revision),
  target: ActionTarget,
});
export type AuditEntry = typeof AuditEntry.Type;

export const ActionRpcs = RpcGroup.make(
  Rpc.make("ExecuteAction", {
    error: ActionError,
    payload: ConsoleAction,
    success: AuditEntry,
  }).middleware(ActionCaller),
  Rpc.make("ListActionAudit", {
    error: ActionError,
    success: Schema.Array(AuditEntry),
  }).middleware(ActionCaller),
  Rpc.make("CanExecuteActions", { success: Schema.Boolean }).middleware(
    ActionCaller
  ),
  Rpc.make("GetDeployerStatus", {
    error: ActionError,
    payload: Schema.Struct({ app: Schema.optionalKey(DeployerApp) }),
    success: DeployerStatus,
  }).middleware(ActionCaller)
);
