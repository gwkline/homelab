import { Context, Schema } from "effect";
import { Rpc, RpcGroup, RpcMiddleware } from "effect/rpc";

import { ActionError } from "./action-error.ts";
import { EmailLabel } from "./models.ts";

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
const BackupJob = Schema.Struct({
  at: Schema.String,
  name: Name,
  outcome: Schema.Literals(["succeeded", "failed"]),
});
const BackupStatus = Schema.Struct({
  activeBackup: Schema.NullOr(Name),
  activeCleanup: Schema.NullOr(Name),
  activeDrill: Schema.NullOr(Name),
  freshness: Schema.Literals(["fresh", "overdue", "unknown"]),
  lastDrill: Schema.NullOr(BackupJob),
  lastSuccess: Schema.NullOr(Schema.String),
  schedule: Schema.String,
  target: ActionTarget,
});
export type BackupStatus = typeof BackupStatus.Type;

export const PvcLookup = Schema.Struct({ name: Name, namespace: Name });
export type PvcLookup = typeof PvcLookup.Type;
const PvcStatus = Schema.Struct({
  canCleanup: Schema.Boolean,
  canExpand: Schema.Boolean,
  requestedBytes: Schema.Finite,
  requestedStorage: Schema.String,
  target: ActionTarget,
});
export type PvcStatus = typeof PvcStatus.Type;
export const maxStorageGi = 1_048_576;
const StorageGi = Schema.Natural.check(
  Schema.isGreaterThan(0),
  Schema.isLessThanOrEqualTo(maxStorageGi)
);
const common = {
  confirmation: Schema.Union([Schema.Literal(true), Name]),
  target: ActionTarget,
};

export const ConsoleAction = Schema.TaggedUnion({
  CleanupPvc: common,
  DeletePod: common,
  ExpandPvc: { ...common, storageGi: StorageGi },
  PauseDeployer: common,
  Restart: { ...common, kind: Controller },
  ResumeDeployer: common,
  ResumeSchedule: common,
  ResyncExternalSecret: common,
  RetryJob: common,
  RollbackApp: { ...common, kind: Controller, previous: RollbackRevision },
  RunRestoreDrill: common,
  RunSchedule: common,
  Scale: {
    ...common,
    kind: Controller,
    replicas: Schema.Natural.check(Schema.isLessThanOrEqualTo(2_147_483_647)),
  },
  SuspendSchedule: common,
  TriggerBackup: common,
});
export type ConsoleAction = typeof ConsoleAction.Type;

export const ActionActor = Context.Service<"console/ActionActor", string>(
  "console/ActionActor"
);

export class ActionCaller extends RpcMiddleware.Service<
  ActionCaller,
  { provides: typeof ActionActor.Identifier }
>()("console/ActionCaller", { error: ActionError }) {}

export const maxHermesPrompt = 1200;
const HermesPrompt = Schema.String.check(
  Schema.isMaxLength(maxHermesPrompt),
  Schema.isPattern(/\S/u)
);
export const HermesSessionId = Schema.String.check(
  Schema.isPattern(/^[a-zA-Z0-9_-]{1,160}$/u)
);
export const HermesRun = Schema.Struct({
  endedAt: Schema.NullOr(Schema.String),
  id: HermesSessionId,
  prompt: Schema.NullOr(HermesPrompt),
  source: Schema.String,
  startedAt: Schema.String,
  status: Schema.String,
  summary: Schema.NullOr(Schema.String),
  task: Schema.String,
});
export type HermesRun = typeof HermesRun.Type;
export const HermesTask = Schema.TaggedUnion({
  New: { prompt: HermesPrompt },
  Rerun: { id: HermesSessionId, prompt: HermesPrompt },
});
export type HermesTask = typeof HermesTask.Type;
export const StartHermesTask = Schema.Struct({
  confirmation: Schema.Boolean,
  task: HermesTask,
});
export type StartHermesTask = typeof StartHermesTask.Type;

const ResourceAuditEntry = Schema.Struct({
  action: Schema.Literals([
    "CleanupPvc",
    "DeletePod",
    "ExpandPvc",
    "PauseDeployer",
    "RerunHermesTask",
    "Restart",
    "ResumeDeployer",
    "ResumeSchedule",
    "ResyncExternalSecret",
    "RetryJob",
    "RollbackApp",
    "RunRestoreDrill",
    "RunSchedule",
    "Scale",
    "StartHermesTask",
    "SuspendSchedule",
    "TriggerBackup",
  ]),
  actor: Schema.String,
  at: Schema.String,
  id: Schema.String,
  phase: Schema.Literals(["requested", "succeeded", "failed", "unknown"]),
  replicas: Schema.optionalKey(Schema.Natural),
  revision: Schema.optionalKey(Revision),
  storageGi: Schema.optionalKey(StorageGi),
  target: ActionTarget,
});
const FeedbackAuditFields = {
  correctLabel: EmailLabel,
  id: Schema.String.check(
    Schema.isPattern(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u)
  ),
  modelVersion: Schema.String.check(Schema.isMaxLength(200)),
  phase: Schema.Literals(["requested", "succeeded", "failed"]),
};

const FeedbackAuditRecord = Schema.Struct(FeedbackAuditFields);
export type FeedbackAuditRecord = typeof FeedbackAuditRecord.Type;

const FeedbackAuditEntry = Schema.Struct({
  ...FeedbackAuditFields,
  action: Schema.Literal("FlagEmailFeedback"),
  actor: Schema.String,
  at: Schema.String,
});
export const AuditEntry = Schema.Union([
  ResourceAuditEntry,
  FeedbackAuditEntry,
]);
export type AuditEntry = typeof AuditEntry.Type;

export const FeedbackAuditRpcs = RpcGroup.make(
  Rpc.make("RecordEmailFeedback", {
    error: ActionError,
    payload: FeedbackAuditRecord,
    success: Schema.Literal(true),
  }).middleware(ActionCaller)
);

export const HermesRpcs = RpcGroup.make(
  Rpc.make("ListHermesRuns", {
    error: ActionError,
    success: Schema.Array(HermesRun),
  }).middleware(ActionCaller),
  Rpc.make("StartHermesTask", {
    error: ActionError,
    payload: StartHermesTask,
    success: Schema.String,
  }).middleware(ActionCaller)
);

export const CanExecuteActionsRpc = Rpc.make("CanExecuteActions", {
  success: Schema.Boolean,
}).middleware(ActionCaller);

export const ActionRpcs = RpcGroup.make(
  Rpc.make("ExecuteAction", {
    error: ActionError,
    payload: ConsoleAction,
    success: ResourceAuditEntry,
  }).middleware(ActionCaller),
  Rpc.make("ListActionAudit", {
    error: ActionError,
    success: Schema.Array(AuditEntry),
  }).middleware(ActionCaller),
  CanExecuteActionsRpc,
  Rpc.make("GetDeployerStatus", {
    error: ActionError,
    payload: Schema.Struct({ app: Schema.optionalKey(DeployerApp) }),
    success: DeployerStatus,
  }).middleware(ActionCaller),
  Rpc.make("GetBackupStatus", {
    error: ActionError,
    success: BackupStatus,
  }).middleware(ActionCaller),
  Rpc.make("GetPvcStatus", {
    error: ActionError,
    payload: PvcLookup,
    success: Schema.NullOr(PvcStatus),
  }).middleware(ActionCaller)
).merge(HermesRpcs);
