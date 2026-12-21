import type { JobInventory, JobsWatch } from "@homelab/api/jobs";

import { localTimestamp } from "../data/time.ts";
import { AppRoute } from "../registry/routes.ts";
import { cronJobRunsOf, jobOutcome, scheduleResult } from "./job-runs.ts";
import { JobsPageDef } from "./jobs-page-def.ts";
import { runHref, runStrip } from "./run-strip.ts";

type JobsRoute = Extract<AppRoute, { _tag: "Jobs" }>;

const runTime = (job: JobInventory) => {
  if (job.completionTime) {
    return `Finished ${localTimestamp(job.completionTime)}`;
  }
  if (job.startTime) {
    return `Started ${localTimestamp(job.startTime)}`;
  }
  return "Start time unavailable";
};

const inventoryRows = (
  inventory: JobsWatch,
  route: JobsRoute,
  term: string
) => {
  const { namespace } = route.search;
  const jobs = inventory.jobs.filter(
    (job) =>
      (!namespace || job.namespace === namespace) &&
      `${job.name} ${job.namespace} ${job.uid ?? ""}`
        .toLocaleLowerCase()
        .includes(term)
  );
  const schedules = inventory.cronJobs.filter(
    (cron) =>
      (!namespace || cron.namespace === namespace) &&
      (`${cron.name} ${cron.namespace} ${cron.schedule}`
        .toLocaleLowerCase()
        .includes(term) ||
        jobs.some(
          (job) =>
            job.namespace === cron.namespace &&
            job.ownerKind === "CronJob" &&
            cron.uid !== null &&
            job.ownerUid === cron.uid
        ))
  );
  // Search chooses schedules, but an older match must not replace the latest run.
  const histories = cronJobRunsOf(schedules, inventory.jobs);
  const standalone = jobs.filter((job) => job.ownerKind !== "CronJob");
  const orphaned = jobs.filter(
    (job) =>
      job.ownerKind === "CronJob" &&
      !inventory.cronJobs.some(
        (cron) =>
          cron.namespace === job.namespace &&
          cron.uid !== null &&
          cron.uid === job.ownerUid
      )
  );
  return { histories, orphaned, standalone };
};
export const JobsInventoryLists = JobsPageDef.fragment(
  (h, inventory: JobsWatch, route: JobsRoute, term: string) => {
    const { histories, orphaned, standalone } = inventoryRows(
      inventory,
      route,
      term
    );
    const live = inventory.jobStatus === "live";
    const runRows = (rows: readonly JobInventory[]) =>
      h.div.class("jobs-list").children(
        ...rows.map((job) =>
          h.article
            .key(job.uid ?? `${job.namespace}/${job.name}`)
            .class("jobs-card", "run-row")
            .children(
              h.div.children(
                h.h3.children(
                  h.a.attrs({ href: runHref(job) }).children(job.name)
                ),
                h.span.children(job.namespace)
              ),
              h.div.children(
                h.strong
                  .class("jobs-result")
                  .attrs({ "data-outcome": jobOutcome(job) })
                  .children(job.suspend ? "Suspended" : jobOutcome(job)),
                h.span.children(runTime(job))
              )
            )
        )
      );
    return [
      h.h2.children("Schedules"),
      histories.length
        ? h.div.class("jobs-list").children(
            ...histories.map((history) => {
              const { cronJob: cron, latest, previous } = history;
              const result = scheduleResult(history, live);
              return h.article
                .key(cron.uid ?? `${cron.namespace}/${cron.name}`)
                .class("jobs-card", "schedule-row")
                .children(
                  h.div.children(
                    h.h3.children(
                      h.a
                        .attrs({
                          href: AppRoute.Job.href({
                            params: {
                              kind: "CronJob",
                              name: cron.name,
                              namespace: cron.namespace,
                            },
                            search: cron.uid ? { uid: cron.uid } : {},
                          }),
                        })
                        .children(cron.name)
                    ),
                    h.span.children(
                      cron.namespace,
                      cron.suspend ? " · Suspended" : ""
                    )
                  ),
                  h.div.children(
                    h.strong
                      .class("jobs-result")
                      .attrs({ "data-outcome": result })
                      .children(result),
                    latest ? h.span.children(runTime(latest)) : null
                  ),
                  latest
                    ? h.div.children(
                        runStrip(h, [latest, ...previous]),
                        h.span.children(
                          previous.length
                            ? "Recent runs · newest last"
                            : "One observed run"
                        )
                      )
                    : null
                );
            })
          )
        : h.p.children(
            inventory.cronJobStatus === "live"
              ? "No matching schedules."
              : "Schedule data unavailable."
          ),
      h.h2.children("Standalone runs"),
      standalone.length
        ? runRows(standalone)
        : h.p.children(
            live ? "No matching standalone runs." : "Run data unavailable."
          ),
      orphaned.length ? h.h2.children("Runs without a known schedule") : null,
      orphaned.length ? runRows(orphaned) : null,
    ];
  }
);
