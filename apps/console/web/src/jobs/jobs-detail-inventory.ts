import type { JobsWatch } from "@homelab/api/jobs";
import type { Html } from "effect/ui/html";

import { AppRoute } from "../registry/routes.ts";
import {
  cronJobRunsOf,
  dailySchedule,
  jobOutcome,
  scheduleResult,
  runDuration,
  runFailureReason,
} from "./job-runs.ts";
import { JobsPageDef } from "./jobs-page-def.ts";
import { runHref, runStrip, recentRunLimit } from "./run-strip.ts";
import { RunTimeline } from "./run-timeline.ts";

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
        RunTimeline(h, job),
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

const recentSummary = (jobs: JobsWatch["jobs"]) => {
  const runs = jobs.slice(0, recentRunLimit);
  if (runs.length === 1) {
    return "One observed run";
  }
  const failures = runs.filter((job) => jobOutcome(job) === "Failed").length;
  const count = failures
    ? `${failures} failed in the last ${runs.length} observed runs`
    : `${runs.length} recent runs`;
  return `${count} · Newest last`;
};

const runContext = <M>(h: Html.H<M>, job: JobsWatch["jobs"][number]) => {
  const reason = runFailureReason(job);
  const duration = runDuration(job);
  if (reason) {
    return h.strong.children(reason);
  }
  return duration === "Not reported" ? null : h.span.children(duration);
};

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
      h.section
        .class("schedule-summary")
        .attrs({ "aria-label": "Schedule summary" })
        .children(
          h.div.children(
            h.h2.children(
              cron.suspend
                ? "Suspended"
                : history &&
                    scheduleResult(history, inventory.jobStatus === "live")
            ),
            h.p.children(dailySchedule(cron.schedule) ?? cron.schedule),
            childJobs.length
              ? h.div
                  .class("schedule-results")
                  .children(
                    runStrip(h, childJobs),
                    h.span.children(recentSummary(childJobs))
                  )
              : null
          ),
          h.dl.children(
            h.dt.children("Last scheduled"),
            h.dd.children(timestamp(h, cron.lastScheduleTime)),
            h.dt.children("Last success"),
            h.dd.children(timestamp(h, cron.lastSuccessfulTime))
          )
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
        ? h.ul
            .class("run-history")
            .children(
              ...childJobs.map((row) =>
                h.li
                  .key(row.uid ?? row.name)
                  .children(
                    h.a.attr("href", runHref(row)).children(row.name),
                    h.span
                      .attr("data-outcome", jobOutcome(row))
                      .children(jobOutcome(row)),
                    h.div
                      .class("history-time")
                      .children(timestamp(h, row.startTime), runContext(h, row))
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
