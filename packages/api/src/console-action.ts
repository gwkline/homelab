import { Schema } from "effect";

export const Name = Schema.String.check(
  Schema.isMaxLength(253),
  Schema.isPattern(/^[a-z0-9](?:[-.a-z0-9]*[a-z0-9])?$/u)
);

export const ActionTarget = Schema.Struct({
  name: Name,
  namespace: Name,
  uid: Schema.String.check(Schema.isPattern(/^[a-z0-9-]{1,100}$/u)),
});
export type ActionTarget = typeof ActionTarget.Type;

export const Controller = Schema.Literals(["Deployment", "StatefulSet"]);
export const Revision = Schema.String.check(
  Schema.isPattern(/^[0-9a-f]{40}$/u)
);
export const RollbackRevision = Schema.Struct({
  at: Schema.String,
  revision: Revision,
});

export const maxStorageGi = 1_048_576;
export const StorageGi = Schema.Natural.check(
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
