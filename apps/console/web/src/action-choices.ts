import { isEligible } from "@homelab/api/action-policy";
import type { ActionTarget, ConsoleAction } from "@homelab/api/actions";
import type { CronJobInventory, JobInventory } from "@homelab/api/jobs";

export const actionLabels = {
  DeletePod: "Delete pod",
  Restart: "Restart rollout",
  ResumeSchedule: "Resume schedule",
  RetryJob: "Rerun failed job",
  RunSchedule: "Run now",
  Scale: "Scale replicas",
  SuspendSchedule: "Suspend schedule",
} satisfies Record<ConsoleAction["_tag"], string>;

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
  row: Observation & { readonly desiredReplicas: number }
): readonly ConsoleAction[] => {
  const target = targetOf(row);
  return target
    ? (
        [
          { _tag: "Restart", confirmation: true, kind, target },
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
        { _tag: "RunSchedule", confirmation: true, target },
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
