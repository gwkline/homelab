import type { JobsWatch } from "@homelab/api/jobs";
import type { Html } from "effect/ui/html";

import { localTimestamp } from "../data/time.ts";
import { AppRoute } from "../registry/routes.ts";
import { cronJobRunsOf, jobOutcome } from "./job-runs.ts";
import { JobsPageDef } from "./jobs-page-def.ts";

type JobsRoute = Extract<AppRoute, { _tag: "Jobs" }>;
const jobMatches = (
  job: JobsWatch["jobs"][number],
  namespace: string | undefined,
  term: string
) =>
  (!namespace || job.namespace === namespace) &&
  (!term ||
    `${job.name} ${job.namespace} ${job.uid ?? ""}`
      .toLocaleLowerCase()
      .includes(term));
const cronJobMatches = (
  job: JobsWatch["cronJobs"][number],
  namespace: string | undefined,
  term: string
) =>
  (!namespace || job.namespace === namespace) &&
  (!term ||
    `${job.name} ${job.namespace} ${job.schedule}`
      .toLocaleLowerCase()
      .includes(term));

const timestamp = <M>(h: Html.H<M>, value: string | null) => {
  if (value === null) {
    return h.span.children("Time unavailable");
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? h.span.children("Time unavailable")
    : h.time
        .attrs({
          "aria-label": `Exact timestamp ${value}`,
          datetime: value,
          title: value,
        })
        .children(date.toLocaleString());
};

const jobLink = <M>(h: Html.H<M>, job: JobsWatch["jobs"][number]) =>
  h.a
    .attrs({
      href: AppRoute.Job.href({
        params: { kind: "Job", name: job.name, namespace: job.namespace },
        search: job.uid ? { uid: job.uid } : {},
      }),
    })
    .children(job.name);

const cronResultLabel = (
  latest: JobsWatch["jobs"][number] | undefined,
  recovered: boolean,
  suspended: boolean
): string => {
  if (latest !== undefined) {
    return recovered ? "Recovered" : jobOutcome(latest);
  }
  return suspended ? "Suspended" : "No run observed";
};

export const JobsInventoryLists = JobsPageDef.fragment(
  // slop: Schedule cards combine UID-scoped current and prior runs.
  (h, inventory: JobsWatch, route: JobsRoute, term: string) => {
    const jobs = inventory.jobs.filter((job) =>
      jobMatches(job, route.search.namespace, term)
    );
    const cronJobs = inventory.cronJobs.filter(
      (cron) =>
        cronJobMatches(cron, route.search.namespace, term) ||
        inventory.jobs.some(
          (job) =>
            jobMatches(job, route.search.namespace, term) &&
            job.namespace === cron.namespace &&
            job.ownerKind === "CronJob" &&
            cron.uid !== null &&
            job.ownerUid === cron.uid
        )
    );
    const scheduledIds = new Set(
      inventory.cronJobs.flatMap((cron) =>
        cron.uid === null ? [] : [`${cron.namespace}/${cron.uid}`]
      )
    );
    const schedules = cronJobRunsOf(cronJobs, jobs).map(
      ({ cronJob: cron, latest, previous, recovered }) =>
        h.article
          .key(cron.uid ?? `${cron.namespace}/${cron.name}`)
          .class("jobs-card")
          .children(
            h.div.class("jobs-card-heading").children(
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
              h.span
                .class("jobs-result")
                .children(cronResultLabel(latest, recovered, cron.suspend))
            ),
            h.p.children(
              `${cron.namespace} · ${cron.schedule} · ${cron.suspend ? "paused" : `last scheduled ${localTimestamp(cron.lastScheduleTime)}`}`
            ),
            cron.lastSuccessfulTime === null
              ? null
              : h.p.children(
                  "Last successful: ",
                  timestamp(h, cron.lastSuccessfulTime)
                ),
            latest
              ? h.p.children(
                  "Latest run: ",
                  jobLink(h, latest),
                  ` · ${jobOutcome(latest)} · `,
                  timestamp(h, latest.completionTime ?? latest.startTime)
                )
              : null,
            previous.length > 0
              ? h.details.children(
                  h.summary.children(`Earlier runs (${previous.length})`),
                  h.ul.children(
                    previous.map((job) =>
                      h.li
                        .key(job.uid ?? `${job.namespace}/${job.name}`)
                        .children(
                          jobLink(h, job),
                          ` · ${jobOutcome(job)} · `,
                          timestamp(h, job.completionTime ?? job.startTime)
                        )
                    )
                  )
                )
              : null
          )
    );
    const standalone = jobs.filter(
      (job) =>
        job.ownerKind !== "CronJob" ||
        job.ownerUid === null ||
        !scheduledIds.has(`${job.namespace}/${job.ownerUid}`)
    );
    return [
      h.h2.children("Schedules"),
      schedules.length
        ? h.div.class("jobs-list").children(...schedules)
        : h.p
            .attrs({ role: "status" })
            .children(
              inventory.cronJobStatus === "live"
                ? "No schedules reported."
                : "Schedule inventory unavailable."
            ),
      h.h2.children("Standalone Jobs"),
      standalone.length
        ? h.div.class("jobs-list").children(
            ...standalone.map((job) =>
              h.article
                .key(job.uid ?? `${job.namespace}/${job.name}`)
                .class("jobs-card")
                .children(
                  h.div
                    .class("jobs-card-heading")
                    .children(
                      h.h3.children(jobLink(h, job)),
                      h.span.class("jobs-result").children(jobOutcome(job))
                    ),
                  h.p.children(
                    `${job.namespace} · `,
                    timestamp(
                      h,
                      job.completionTime ?? job.startTime ?? job.created
                    )
                  ),
                  ...job.conditions.map((condition, index) =>
                    h.p
                      .key(`${job.uid ?? job.name}-${index}`)
                      .children(`${condition.type}: ${condition.reason}`)
                  )
                )
            )
          )
        : h.p
            .attrs({ role: "status" })
            .children(
              inventory.jobStatus === "live"
                ? "No standalone Jobs reported."
                : "Job inventory unavailable."
            ),
    ];
  }
);
