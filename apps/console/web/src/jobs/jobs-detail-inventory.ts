import type { JobsWatch } from "@homelab/api/jobs";
import type { Html } from "effect/ui/html";

import { AppRoute } from "../registry/routes.ts";
import {
  cronJobRunsOf,
  dailySchedule,
  jobOutcome,
  runDuration,
  scheduleResult,
} from "./job-runs.ts";
import { JobsPageDef } from "./jobs-page-def.ts";

const timestamp = <M>(h: Html.H<M>, value: string | null | undefined) => {
  if (value === null || value === undefined) {
    return h.span.children("Not reported");
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? h.span.children("Not reported")
    : h.time
        .attrs({
          "aria-label": `Exact timestamp ${value}`,
          datetime: value,
          title: value,
        })
        .children(date.toLocaleString());
};

export const JobInventoryDetail = JobsPageDef.fragment(
  (h, job: JobsWatch["jobs"][number]) =>
    h.div
      .class("jobs-card")
      .children(
        h.h2.children(jobOutcome(job)),
        job.conditions.some(
          (condition) =>
            condition.type === "Failed" &&
            condition.status === "True" &&
            condition.reason === "BackoffLimitExceeded"
        )
          ? h.p.children("The run reached its retry limit.")
          : null,
        h.dl.children(
          h.dt.children("Started"),
          h.dd.children(timestamp(h, job.startTime)),
          h.dt.children("Completed"),
          h.dd.children(timestamp(h, job.completionTime)),
          h.dt.children("Duration"),
          h.dd.children(runDuration(job))
        ),
        h.details.children(
          h.summary.children("Technical details"),
          h.dl.children(
            h.dt.children("Desired state"),
            h.dd.children(job.suspend ? "Suspended" : "Not suspended"),
            h.dt.children("Active"),
            h.dd.children(
              job.active === undefined ? "Not reported" : String(job.active)
            ),
            h.dt.children("Succeeded"),
            h.dd.children(
              job.succeeded === undefined
                ? "Not reported"
                : String(job.succeeded)
            ),
            h.dt.children("Failed"),
            h.dd.children(
              job.failed === undefined ? "Not reported" : String(job.failed)
            )
          ),
          h.h2.children("Controller conditions"),
          job.conditions.length
            ? h.ul.children(
                ...job.conditions.map((condition, index) =>
                  h.li
                    .key(`${condition.type}-${index}`)
                    .children(
                      `${condition.type}: ${condition.status} · ${condition.reason} · `,
                      timestamp(h, condition.lastTransitionTime)
                    )
                )
              )
            : h.p.children("No conditions reported.")
        )
      )
);

export const CronJobInventoryDetail = JobsPageDef.fragment(
  (h, cron: JobsWatch["cronJobs"][number], inventory: JobsWatch) => {
    const [history] = cronJobRunsOf([cron], inventory.jobs);
    const childJobs = history?.latest
      ? [history.latest, ...history.previous]
      : [];
    const activeJobs = cron.activeJobs.map((reference) => ({
      job: reference.uid
        ? inventory.jobs.find(
            (row) =>
              row.namespace === cron.namespace && row.uid === reference.uid
          )
        : undefined,
      reference,
    }));
    return h.div.class("jobs-card").children(
      h.h2.children(
        cron.suspend
          ? "Suspended"
          : history && scheduleResult(history, inventory.jobStatus === "live")
      ),
      h.dl.children(
        h.dt.children("Schedule"),
        h.dd.children(dailySchedule(cron.schedule) ?? cron.schedule),
        h.dt.children("Suspended"),
        h.dd.children(cron.suspend ? "Yes" : "No"),
        h.dt.children("Last schedule"),
        h.dd.children(timestamp(h, cron.lastScheduleTime)),
        h.dt.children("Last successful run"),
        h.dd.children(timestamp(h, cron.lastSuccessfulTime))
      ),
      h.details.children(
        h.summary.children("Technical details"),
        h.p.children("Schedule expression"),
        h.code.children(cron.schedule),
        h.p.children("Active run references"),
        activeJobs.length
          ? h.ul.children(
              ...activeJobs.map(({ reference, job }) =>
                h.li.key(reference.uid ?? reference.name).children(
                  job
                    ? h.a
                        .attrs({
                          href: AppRoute.Job.href({
                            params: {
                              kind: "Job",
                              name: job.name,
                              namespace: job.namespace,
                            },
                            search: { uid: reference.uid ?? undefined },
                          }),
                        })
                        .children(reference.name)
                    : `${reference.name} · Job UID unavailable or not in the current list`
                )
              )
            )
          : h.p.children("No active Job references reported.")
      ),
      h.h2.children("Run history"),
      inventory.jobStatus !== "live" && childJobs.length
        ? h.p.children("Run updates paused. Showing last known history.")
        : null,
      childJobs.length
        ? h.ul.class("run-history").children(
            ...childJobs.map((row) =>
              h.li.key(row.uid ?? row.name).children(
                h.a
                  .attrs({
                    href: AppRoute.Job.href({
                      params: {
                        kind: "Job",
                        name: row.name,
                        namespace: row.namespace,
                      },
                      search: row.uid ? { uid: row.uid } : {},
                    }),
                  })
                  .children(row.name),
                h.span.children(jobOutcome(row)),
                timestamp(h, row.startTime)
              )
            )
          )
        : h.p.children(
            inventory.jobStatus === "live" && cron.uid
              ? "No runs observed."
              : "Run history unavailable."
          )
    );
  }
);
