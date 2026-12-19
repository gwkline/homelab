import type { JobInventory } from "@homelab/api/jobs";
import type { DeploymentInventory } from "@homelab/api/workloads";
import type { Machine } from "@homelab/domain/machine";

import { jobOutcome } from "../jobs/job-runs.ts";
import { AppRoute } from "../registry/routes.ts";
import { readinessOf } from "../workloads/readiness.ts";
import { linkTo } from "../workloads/workloads-model.ts";

// Match scheduled runs by owner identity so a recreated schedule never
// inherits the last outcome from another schedule with the same name.
const latestRuns = (jobs: readonly JobInventory[]) => {
  const latest = new Map<string, JobInventory>();
  for (const job of jobs) {
    const key =
      job.ownerKind === "CronJob" && job.ownerUid
        ? `${job.namespace}/CronJob/${job.ownerUid}`
        : `${job.namespace}/Job/${job.uid ?? job.name}`;
    const previous = latest.get(key);
    if (
      !previous ||
      (job.startTime ?? job.created) > (previous.startTime ?? previous.created)
    ) {
      latest.set(key, job);
    }
  }
  return [...latest.values()];
};

interface Coverage {
  apps: readonly DeploymentInventory[] | null;
  jobs: readonly JobInventory[] | null;
  machines: readonly Pick<Machine, "name" | "ready" | "conditions">[] | null;
}
interface Finding {
  kind: string;
  name: string;
  detail: string;
  href: string;
  unknown: boolean;
}

const appFinding = (deployment: DeploymentInventory): Finding[] => {
  const group = {
    deployment,
    kind: "Deployment",
    name: deployment.name,
    namespace: deployment.namespace,
    pods: [],
    uid: deployment.uid ?? null,
  };
  const state = readinessOf(group);
  const unknown =
    deployment.desiredReplicas > 0 &&
    state.ready === undefined &&
    (deployment.readyReplicas === undefined ||
      (deployment.observedGeneration !== undefined &&
        deployment.observedGeneration !== deployment.generation));
  if (!state.attention && !unknown) {
    return [];
  }
  return [
    {
      detail:
        state.attention &&
        state.note &&
        (state.ready === undefined || state.ready === state.target)
          ? state.note
          : state.label,
      href: linkTo(group, {}),
      kind: "App",
      name: `${deployment.namespace}/${deployment.name}`,
      unknown: !state.attention,
    },
  ];
};

const jobFinding = (job: JobInventory): Finding[] => {
  const outcome = jobOutcome(job);
  if (outcome !== "Failed" && outcome !== "Result unknown") {
    return [];
  }
  return [
    {
      detail: outcome === "Failed" ? "Latest run failed" : "Result unknown",
      href: AppRoute.Job.href({
        params: { kind: "Job", name: job.name, namespace: job.namespace },
        search: job.uid ? { uid: job.uid } : {},
      }),
      kind: "Automation",
      name: `${job.namespace}/${job.name}`,
      unknown: outcome !== "Failed",
    },
  ];
};

const countLabel = (count: number, label: string) =>
  `${count} ${label}${count === 1 ? "" : "s"}`;

export const healthOf = ({ apps, jobs, machines }: Coverage) => {
  const runs = latestRuns(jobs ?? []);
  const findings: Finding[] = [
    ...(machines ?? [])
      .filter((m) => !m.ready)
      .map((m) => {
        const detail = machineState(m);
        return {
          detail,
          href: AppRoute.Machine.href({ params: { name: m.name } }),
          kind: "Machine",
          name: m.name,
          unknown: detail === "Readiness unknown",
        };
      }),
    ...(apps ?? []).flatMap(appFinding),
    ...runs.flatMap(jobFinding),
  ];
  const unavailable = [
    ...(machines ? [] : ["machines"]),
    ...(apps ? [] : ["apps"]),
    ...(jobs ? [] : ["automations"]),
  ];
  const observed = [
    countLabel(machines?.length ?? 0, "machine"),
    countLabel(apps?.length ?? 0, "app"),
    countLabel(runs.length, "latest run"),
  ];
  const title = titleOf(
    findings,
    unavailable.length > 0,
    Boolean(machines?.length || apps?.length || runs.length)
  );
  return {
    coverage: unavailable.length
      ? `Updates unavailable for ${unavailable.join(", ")}`
      : observed.join(" · "),
    findings: findings.toSorted(
      (a, b) => Number(a.unknown) - Number(b.unknown)
    ),
    title,
  };
};

const titleOf = (findings: Finding[], partial: boolean, observed: boolean) => {
  const count = findings.filter((item) => !item.unknown).length;
  if (count) {
    return count === 1
      ? "1 item needs attention"
      : `${count} items need attention`;
  }
  if (partial || findings.length) {
    return "Some status is unknown";
  }
  return observed
    ? "No problems reported in observed resources"
    : "No resources observed";
};
export const machineState = (
  machine: Pick<Machine, "ready" | "conditions">
) => {
  if (machine.ready) {
    return "Ready";
  }
  return machine.conditions?.some(
    (c) => c.type === "Ready" && c.status === "Unknown"
  )
    ? "Readiness unknown"
    : "Not ready";
};
