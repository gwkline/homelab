import type { JobInventory, JobsWatch } from "@homelab/api/jobs";
import type { DeploymentInventory } from "@homelab/api/workloads";
import type { Machine } from "@homelab/domain/machine";
import { machineState } from "@homelab/domain/machine";

import { jobOutcome, runFailureReason } from "../jobs/job-runs.ts";
import { AppRoute } from "../registry/routes.ts";
import { readinessOf } from "../workloads/readiness.ts";
import { linkTo } from "../workloads/workloads-model.ts";

// Match scheduled runs by owner identity so a recreated schedule never
// inherits the last outcome from another schedule with the same name.
const scheduleKey = (namespace: string, uid: string) =>
  `${namespace}/CronJob/${uid}`;
const runKey = (job: JobInventory) =>
  job.ownerKind === "CronJob" && job.ownerUid
    ? scheduleKey(job.namespace, job.ownerUid)
    : `${job.namespace}/Job/${job.uid ?? job.name}`;
const runTime = (job: JobInventory) => job.startTime ?? job.created;

const latestRuns = (jobs: readonly JobInventory[]) => {
  const latest = new Map<string, JobInventory>();
  for (const job of jobs) {
    const key = runKey(job);
    const previous = latest.get(key);
    if (!previous || runTime(job) > runTime(previous)) {
      latest.set(key, job);
    }
  }
  return latest;
};

export const automationCoverage = ({
  cronJobs,
  cronJobStatus,
  jobs,
  jobStatus,
}: JobsWatch) => {
  const latest = latestRuns(jobs);
  const outcomes = { Failed: 0, "Result unknown": 0, Running: 0, Succeeded: 0 };
  for (const job of latest.values()) {
    outcomes[jobOutcome(job)] += 1;
  }
  const successes = latestRuns(
    jobs.filter((job) => jobOutcome(job) === "Succeeded")
  );
  const recovered = jobs.filter((job) => {
    const success = successes.get(runKey(job));
    return (
      job.ownerKind === "CronJob" &&
      success &&
      runTime(success) > runTime(job) &&
      jobOutcome(job) === "Failed"
    );
  }).length;
  const unobserved =
    cronJobStatus === "live" && jobStatus === "live"
      ? cronJobs.filter(
          ({ namespace, uid }) =>
            !uid || !latest.has(scheduleKey(namespace, uid))
        ).length
      : null;
  return { observed: latest.size, outcomes, recovered, unobserved };
};

interface Coverage {
  apps: readonly DeploymentInventory[] | null;
  jobs: readonly JobInventory[] | null;
  machines: readonly Pick<Machine, "name" | "ready" | "conditions">[] | null;
}
export interface Finding {
  kind: string;
  name: string;
  detail: string;
  href: string;
  unknown: boolean;
}

export const appFinding = (deployment: DeploymentInventory): Finding[] => {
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
      detail:
        outcome === "Failed"
          ? ["Latest run failed", runFailureReason(job)]
              .filter(Boolean)
              .join(" · ")
          : "Result unknown",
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

const gapsOf = (
  { apps, jobs, machines }: Coverage,
  waiting: readonly string[]
) => {
  const unavailable = [
    ...(machines ? [] : ["machines"]),
    ...(apps ? [] : ["apps"]),
    ...(jobs ? [] : ["automations"]),
  ].filter((source) => !waiting.includes(source));
  return {
    gaps: [
      ...(waiting.length
        ? [`Waiting for updates from ${waiting.join(", ")}`]
        : []),
      ...(unavailable.length
        ? [`Updates unavailable for ${unavailable.join(", ")}`]
        : []),
    ],
    unavailable,
  };
};

export const healthOf = (
  { apps, jobs, machines }: Coverage,
  {
    extra = [],
    waiting = [],
  }: {
    readonly extra?: readonly Finding[];
    readonly waiting?: readonly string[];
  } = {}
) => {
  const runs = [...latestRuns(jobs ?? []).values()];
  const findings: Finding[] = [
    ...extra,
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
  const { gaps, unavailable } = gapsOf({ apps, jobs, machines }, waiting);
  const title = titleOf(
    findings,
    { unavailable: unavailable.length > 0, waiting: waiting.length > 0 },
    Boolean(machines?.length || apps?.length || runs.length)
  );
  return {
    coverage: gaps.join(" · "),
    findings: findings.toSorted(
      (a, b) => Number(a.unknown) - Number(b.unknown)
    ),
    title,
  };
};

const titleOf = (
  findings: Finding[],
  gaps: { unavailable: boolean; waiting: boolean },
  observed: boolean
) => {
  const count = findings.filter((item) => !item.unknown).length;
  if (count) {
    return count === 1
      ? "1 item needs attention"
      : `${count} items need attention`;
  }
  if (gaps.unavailable || findings.length) {
    return "Some status is unknown";
  }
  if (gaps.waiting) {
    return "Checking for problems";
  }
  return observed
    ? "No problems reported in observed resources"
    : "No resources observed";
};
