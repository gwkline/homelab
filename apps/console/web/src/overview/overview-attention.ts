import type { JobsWatch } from "@homelab/api/jobs";
import type { WorkloadsWatch } from "@homelab/api/workloads";
import type { Html } from "effect/ui/html";

import { jobOutcome } from "../jobs/job-runs.ts";
import { AppRoute } from "../registry/routes.ts";

const currentFailures = (jobs: JobsWatch["jobs"]) => {
  const groups = new Map<string, JobsWatch["jobs"]>();
  for (const job of jobs) {
    const key =
      job.ownerKind === "CronJob" && job.ownerUid
        ? `${job.namespace}/CronJob/${job.ownerUid}`
        : `${job.namespace}/Job/${job.uid ?? job.name}`;
    groups.set(key, [...(groups.get(key) ?? []), job]);
  }
  return [...groups.values()].flatMap((runs) => {
    const [latest] = runs.toSorted((a, b) =>
      (b.startTime ?? b.created).localeCompare(a.startTime ?? a.created)
    );
    if (latest === undefined) {
      return [];
    }
    return jobOutcome(latest) === "Failed" ? [latest] : [];
  });
};

export const appAndJobAttention = <M>(
  h: Html.H<M>,
  workloads: WorkloadsWatch | null,
  workloadsLive: boolean,
  batch: JobsWatch | null,
  batchLive: boolean
) => {
  const deployments = (workloads?.deployments ?? []).filter(
    (deployment) =>
      deployment.desiredReplicas > 0 &&
      deployment.readyReplicas !== undefined &&
      deployment.readyReplicas < deployment.desiredReplicas
  );
  const readinessUnknown = (workloads?.deployments ?? []).filter(
    (deployment) =>
      deployment.desiredReplicas > 0 && deployment.readyReplicas === undefined
  ).length;
  const jobs = currentFailures(batch?.jobs ?? []);
  const unknown = !workloadsLive || !batchLive;
  let availabilityMessage: string | null = null;
  if (unknown) {
    availabilityMessage =
      "Some app or job status is unknown while a feed connects or recovers.";
  } else if (readinessUnknown > 0) {
    availabilityMessage = `Readiness unavailable for ${readinessUnknown} app${readinessUnknown === 1 ? "" : "s"}.`;
  }
  return h.section
    .class("overview-panel overview-current-issues")
    .attrs({ "aria-labelledby": "overview-issues-title" })
    .children(
      h.div
        .class("overview-panel-heading")
        .children(
          h.div.children(
            h.span.class("overview-eyebrow").children("CURRENT SIGNALS"),
            h.h2
              .attr("id", "overview-issues-title")
              .children("Apps and automations")
          ),
          h.a.attr("href", AppRoute.Issues.href()).children("Issues")
        ),
      availabilityMessage === null
        ? null
        : h.p.attrs({ role: "status" }).children(availabilityMessage),
      deployments.map((deployment) =>
        h.p
          .key(`deployment:${deployment.namespace}/${deployment.name}`)
          .children(
            h.a
              .attrs({
                href: AppRoute.Workloads.href({
                  params: {
                    "*": `${deployment.namespace}/Deployment/${deployment.name}`,
                  },
                }),
              })
              .children(`${deployment.namespace}/${deployment.name}`),
            ` · ${deployment.readyReplicas ?? 0}/${deployment.desiredReplicas} ready`
          )
      ),
      jobs.map((job) =>
        h.p.key(`job:${job.uid ?? `${job.namespace}/${job.name}`}`).children(
          h.a
            .attrs({
              href: AppRoute.Job.href({
                params: {
                  kind: "Job",
                  name: job.name,
                  namespace: job.namespace,
                },
                search: job.uid ? { uid: job.uid } : {},
              }),
            })
            .children(`${job.namespace}/${job.name}`),
          ` · ${job.conditions.find((condition) => condition.type === "Failed" && condition.status === "True")?.reason ?? `${job.failed ?? 0} failed`}`
        )
      ),
      !unknown &&
        readinessUnknown === 0 &&
        deployments.length === 0 &&
        jobs.length === 0
        ? h.p
            .class("overview-attention-clear")
            .children("No current app or job failures reported.")
        : null
    );
};
