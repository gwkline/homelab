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
const common = {
  confirmation: Schema.Union([Schema.Literal(true), Name]),
  target: ActionTarget,
};

export const ConsoleAction = Schema.TaggedUnion({
  DeletePod: common,
  Restart: { ...common, kind: Controller },
  ResumeSchedule: common,
  RetryJob: common,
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
    "Restart",
    "ResumeSchedule",
    "RetryJob",
    "RunSchedule",
    "Scale",
    "SuspendSchedule",
  ]),
  actor: Schema.String,
  at: Schema.String,
  id: Schema.String,
  phase: Schema.Literals(["requested", "succeeded", "failed", "unknown"]),
  replicas: Schema.optionalKey(Schema.Natural),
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
  )
);
