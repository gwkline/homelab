import { canRestart, isEligible } from "@homelab/api/action-policy";
import type {
  ActionTarget,
  AuditEntry,
  ConsoleAction,
  DeployerStatus,
} from "@homelab/api/actions";
import type { CronJobInventory, JobInventory } from "@homelab/api/jobs";

export const actionLabels = {
  CleanupPvc: "Clean up old backups",
  DeletePod: "Delete pod",
  ExpandPvc: "Expand volume",
  FlagEmailFeedback: "Flag email feedback",
  PauseDeployer: "Pause deployer",
  RerunHermesTask: "Re-run Hermes task",
  Restart: "Restart rollout",
  ResumeDeployer: "Resume deployer",
  ResumeSchedule: "Resume schedule",
  ResyncExternalSecret: "Request resync",
  RetryJob: "Rerun failed job",
  RollbackApp: "Roll back app",
  RunRestoreDrill: "Run restore drill",
  RunSchedule: "Run now",
  Scale: "Scale replicas",
  StartHermesTask: "Start Hermes task",
  SuspendSchedule: "Suspend schedule",
  SyncKnowledgeSource: "Sync Knowledge source",
  TriggerBackup: "Trigger backup now",
} satisfies Record<AuditEntry["action"], string>;

interface Observation {
  readonly name: string;
  readonly namespace: string;
  readonly uid?: string | null | undefined;
}

const targetOf = ({
  name,
  namespace,
  uid,
}: Observation): ActionTarget | undefined =>
  uid ? { name, namespace, uid } : undefined;

export const resyncControl = (row: Observation): readonly ConsoleAction[] => {
  const target = targetOf(row);
  const action = target
    ? ({ _tag: "ResyncExternalSecret", confirmation: true, target } as const)
    : null;
  return action && isEligible(action) ? [action] : [];
};

export const deployerControl = (
  status: DeployerStatus | null
): readonly ConsoleAction[] =>
  status?.schedule && (!status.schedule.paused || status.queuePending === false)
    ? [
        {
          _tag: status.schedule.paused ? "ResumeDeployer" : "PauseDeployer",
          confirmation: true,
          target: status.schedule.target,
        },
      ]
    : [];

export const rollbackControl = (
  kind: "Deployment" | "StatefulSet",
  row: Observation,
  status: DeployerStatus | null
): readonly ConsoleAction[] => {
  const target = targetOf(row);
  if (
    !target ||
    !status?.schedule?.paused ||
    status.schedule.active ||
    status.queuePending !== false ||
    status.app?.uid !== target.uid ||
    !status.app.previous
  ) {
    return [];
  }
  return (
    [
      {
        _tag: "RollbackApp",
        confirmation: true,
        kind,
        previous: status.app.previous,
        target,
      },
    ] satisfies ConsoleAction[]
  ).filter(isEligible);
};

export const podActions = (row: Observation): readonly ConsoleAction[] => {
  const target = targetOf(row);
  return target
    ? (
        [
          { _tag: "DeletePod", confirmation: true, target },
        ] satisfies ConsoleAction[]
      ).filter(isEligible)
    : [];
};

export const workloadActions = (
  kind: "Deployment" | "StatefulSet",
  row: Observation & {
    readonly desiredReplicas: number;
    readonly paused?: boolean;
    readonly updateStrategy?: string;
  }
): readonly ConsoleAction[] => {
  const target = targetOf(row);
  return target
    ? (
        [
          ...(canRestart(row.paused, row.updateStrategy)
            ? [
                {
                  _tag: "Restart" as const,
                  confirmation: true as const,
                  kind,
                  target,
                },
              ]
            : []),
          {
            _tag: "Scale",
            confirmation: true,
            kind,
            replicas: row.desiredReplicas,
            target,
          },
        ] satisfies ConsoleAction[]
      ).filter(isEligible)
    : [];
};

export const batchActions = (
  job: JobInventory | undefined,
  cron?: CronJobInventory
): readonly ConsoleAction[] => {
  const row = job ?? cron;
  if (!row) {
    return [];
  }
  const target = targetOf(row);
  if (!target) {
    return [];
  }
  if (cron) {
    return (
      [
        ...(cron.manualRunAllowed === true
          ? [
              {
                _tag: "RunSchedule" as const,
                confirmation: true as const,
                target,
              },
            ]
          : []),
        {
          _tag: cron.suspend ? "ResumeSchedule" : "SuspendSchedule",
          confirmation: true,
          target,
        },
      ] satisfies ConsoleAction[]
    ).filter(isEligible);
  }
  if (
    job?.conditions.some(
      (condition) => condition.type === "Failed" && condition.status === "True"
    )
  ) {
    return (
      [
        { _tag: "RetryJob", confirmation: true, target },
      ] satisfies ConsoleAction[]
    ).filter(isEligible);
  }
  return [];
};
