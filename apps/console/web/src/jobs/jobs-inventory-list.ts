import type { JobInventory, JobsWatch } from "@homelab/api/jobs";

import { localTimestamp } from "../data/time.ts";
import { AppRoute } from "../registry/routes.ts";
import {
  cronJobRunsOf,
  jobOutcome,
  scheduleResult,
  runFailureReason,
} from "./job-runs.ts";
import { JobsPageDef } from "./jobs-page-def.ts";
import { isOutcome, outcomes } from "./jobs-route.ts";
import { runHref, runLane, runWindow } from "./run-strip.ts";
import type { RunWindow } from "./run-strip.ts";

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
      `${job.name} ${job.namespace} ${job.uid ?? ""} ${job.ownerName ?? ""}`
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
  return { histories, jobs, orphaned, standalone };
};

const RunAxis = JobsPageDef.fragment((h, window: RunWindow | null) =>
  window && window.end > window.start
    ? h.div
        .class("run-axis")
        .children(
          h.span.children(localTimestamp(new Date(window.start).toISOString())),
          h.span.children(localTimestamp(new Date(window.end).toISOString()))
        )
    : null
);
const OutcomeFilters = JobsPageDef.fragment(
  (
    h,
    jobs: readonly JobInventory[],
    status: JobsRoute["search"]["status"],
    live: boolean
  ) =>
    live && (jobs.length || isOutcome(status))
      ? h.div
          .class("run-filters")
          .attrs({ "aria-label": "Filter observed runs", role: "group" })
          .children(
            ...(["failed", "running", "succeeded", "unknown"] as const).map(
              (key) => {
                const count = jobs.filter(
                  (job) => jobOutcome(job) === outcomes[key]
                ).length;
                if (key === "unknown" && !count && status !== key) {
                  return null;
                }
                return h.button
                  .key(key)
                  .class("button", "button-secondary", "button-sm")
                  .attrs({
                    "aria-pressed": key === status ? "true" : "false",
                    "data-outcome": key,
                    type: "button",
                  })
                  .on("click", {
                    _tag: "SearchChanged" as const,
                    status: key === status ? undefined : key,
                  })
                  .children(outcomes[key], h.strong.children(String(count)));
              }
            )
          )
      : null
);
const RunRows = JobsPageDef.fragment(
  (
    h,
    rows: readonly JobInventory[],
    selection: boolean,
    window: RunWindow | null
  ) =>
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
              h.span.children(
                job.namespace,
                job.ownerKind === "CronJob" && job.ownerName
                  ? ` · ${job.ownerName}`
                  : ""
              )
            ),
            h.div.children(
              h.strong
                .class("jobs-result")
                .attrs({ "data-outcome": jobOutcome(job) })
                .children(
                  job.suspend && !selection ? "Suspended" : jobOutcome(job)
                ),
              runFailureReason(job)
                ? h.span.children(runFailureReason(job))
                : null,
              h.span.children(runTime(job))
            ),
            window ? runLane(h, [job], window) : null
          )
      )
    )
);
const MatchingRuns = JobsPageDef.fragment(
  (
    h,
    jobs: readonly JobInventory[],
    selection: string,
    live: boolean,
    window: RunWindow | null
  ) => {
    const matches = jobs
      .filter((job) => jobOutcome(job) === selection)
      .toSorted((a, b) =>
        (b.startTime ?? b.created).localeCompare(a.startTime ?? a.created)
      );
    const empty = live
      ? "No observed runs match this outcome."
      : "Run data unavailable.";
    return [
      h.h2.children(
        selection === "Result unknown"
          ? "Runs with unknown results"
          : `${selection} runs`
      ),
      matches.length ? RunAxis(h, window) : null,
      matches.length
        ? RunRows(h, matches, true, window)
        : h.p.attrs({ role: "status" }).children(empty),
    ];
  }
);
export const JobsInventoryLists = JobsPageDef.fragment(
  (h, inventory: JobsWatch, route: JobsRoute, term: string) => {
    const { histories, jobs, orphaned, standalone } = inventoryRows(
      inventory,
      route,
      term
    );
    const live = inventory.jobStatus === "live";
    const { status } = route.search;
    const selection = isOutcome(status) ? outcomes[status] : null;
    const controls = OutcomeFilters(h, jobs, status, live);
    // Spans every observed run so searching never rescales the axis.
    const window = runWindow(inventory.jobs, inventory.lastUpdatedAt);
    if (selection) {
      return [controls, ...MatchingRuns(h, jobs, selection, live, window)];
    }
    return [
      controls,
      h.h2.children("Schedules"),
      histories.some((history) => history.latest) ? RunAxis(h, window) : null,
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
                  latest && window
                    ? runLane(h, [latest, ...previous], window)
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
      standalone.length ? RunAxis(h, window) : null,
      standalone.length
        ? RunRows(h, standalone, false, window)
        : h.p.children(
            live ? "No matching standalone runs." : "Run data unavailable."
          ),
      orphaned.length ? h.h2.children("Runs without a known schedule") : null,
      orphaned.length ? RunRows(h, orphaned, false, window) : null,
    ];
  }
);
