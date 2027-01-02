import { Context, Schema } from "effect";
import { Rpc, RpcGroup, RpcMiddleware } from "effect/rpc";

import { ActionError } from "./action-error.ts";
import {
  ActionTarget,
  ConsoleAction,
  Controller,
  Name,
  Revision,
  RollbackRevision,
  StorageGi,
} from "./console-action.ts";
import { EmailLabel } from "./email-label.ts";
import { EmailFeedback, FeedbackResult } from "./models.ts";
import { TrainedModel } from "./training.ts";
import { WakeRequest, WakeStatus, WakeTargetAlias } from "./wake-on-lan.ts";

export { ActionError } from "./action-error.ts";
export { ActionTarget, ConsoleAction, maxStorageGi } from "./console-action.ts";
export {
  WakePhase,
  WakeRequest,
  WakeStatus,
  WakeTargetAlias,
} from "./wake-on-lan.ts";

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
    "SyncKnowledgeSource",
    "TriggerBackup",
    "WakeMachine",
  ]),
  actor: Schema.String,
  at: Schema.String,
  id: Schema.String,
  phase: Schema.Literals(["requested", "succeeded", "failed", "unknown"]),
  replicas: Schema.optionalKey(Schema.Natural),
  revision: Schema.optionalKey(Revision),
  storageGi: Schema.optionalKey(StorageGi),
  target: Schema.Union([
    ActionTarget,
    Schema.Struct({
      name: Schema.String.check(
        Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u)
      ),
      namespace: Name,
    }),
  ]),
});
const FeedbackAuditFields = {
  correctLabel: EmailLabel,
  id: Schema.String.check(
    Schema.isPattern(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u)
  ),
  modelVersion: Schema.String.check(Schema.isMaxLength(200)),
  phase: Schema.Literals(["requested", "succeeded", "failed", "unknown"]),
};

const ModelFeedbackRecord = Schema.Struct({
  ...EmailFeedback.fields,
  id: FeedbackAuditFields.id,
  modelVersion: FeedbackAuditFields.modelVersion,
});
export type ModelFeedbackRecord = typeof ModelFeedbackRecord.Type;

const FeedbackAuditEntry = Schema.Struct({
  ...FeedbackAuditFields,
  action: Schema.Literal("FlagEmailFeedback"),
  actor: Schema.String,
  at: Schema.String,
});
const ModelReleaseAuditEntry = Schema.Struct({
  action: Schema.Literals(["PromoteModel", "RollbackModel"]),
  actor: Schema.String,
  at: Schema.String,
  id: Schema.String,
  model: TrainedModel,
  phase: Schema.Literals(["requested", "succeeded", "failed", "unknown"]),
  version: Schema.String,
});
export const AuditEntry = Schema.Union([
  ResourceAuditEntry,
  FeedbackAuditEntry,
  ModelReleaseAuditEntry,
]);
export type AuditEntry = typeof AuditEntry.Type;

export const ModelFeedbackRpcs = RpcGroup.make(
  Rpc.make("StoreEmailFeedback", {
    error: ActionError,
    payload: ModelFeedbackRecord,
    success: FeedbackResult,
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
  Rpc.make("WakeMachine", {
    error: ActionError,
    payload: WakeRequest,
    success: WakeStatus,
  })
    .annotate(Rpc.ParseOptions, { onExcessProperty: "error" })
    .middleware(ActionCaller),
  Rpc.make("GetWakeStatus", {
    error: ActionError,
    payload: Schema.Struct({ alias: WakeTargetAlias }),
    success: Schema.NullOr(WakeStatus),
  })
    .annotate(Rpc.ParseOptions, { onExcessProperty: "error" })
    .middleware(ActionCaller),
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
