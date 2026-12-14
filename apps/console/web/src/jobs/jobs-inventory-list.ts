import type { JobsWatch } from "@homelab/api/jobs";

import { AppRoute } from "../registry/routes.ts";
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

export const JobsInventoryLists = JobsPageDef.fragment(
  (h, inventory: JobsWatch, route: JobsRoute, term: string) => {
    const jobs = inventory.jobs.filter((job) =>
      jobMatches(job, route.search.namespace, term)
    );
    const cronJobs = inventory.cronJobs.filter((job) =>
      cronJobMatches(job, route.search.namespace, term)
    );
    return [
      h.h2.children("Jobs"),
      jobs.length
        ? h.div.class("jobs-list").children(
            ...jobs.map((job) =>
              h.article
                .class("jobs-card")
                .key(job.uid ?? `${job.namespace}/${job.name}`)
                .children(
                  h.h3.children(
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
                      .children(job.name)
                  ),
                  h.p.children(
                    `${job.namespace} · active ${job.active ?? "not reported"} · succeeded ${job.succeeded ?? "not reported"} · failed ${job.failed ?? "not reported"}`
                  ),
                  h.p.children(
                    `Started ${job.startTime ?? "not reported"} · completed ${job.completionTime ?? "not reported"}`
                  ),
                  ...job.conditions.map((condition, index) =>
                    h.p
                      .key(`${job.uid ?? job.name}-${index}`)
                      .children(
                        `${condition.type}: ${condition.status} · ${condition.reason}`
                      )
                  )
                )
            )
          )
        : h.p
            .attrs({ role: "status" })
            .children(
              inventory.jobStatus === "live"
                ? "No Jobs reported."
                : "Job inventory unavailable; showing observed activity below."
            ),
      h.h2.children("CronJobs"),
      cronJobs.length
        ? h.div.class("jobs-list").children(
            ...cronJobs.map((job) =>
              h.article
                .class("jobs-card")
                .key(job.uid ?? `${job.namespace}/${job.name}`)
                .children(
                  h.h3.children(
                    h.a
                      .attrs({
                        href: AppRoute.Job.href({
                          params: {
                            kind: "CronJob",
                            name: job.name,
                            namespace: job.namespace,
                          },
                          search: job.uid ? { uid: job.uid } : {},
                        }),
                      })
                      .children(job.name)
                  ),
                  h.p.children(
                    `${job.namespace} · schedule ${job.schedule} · ${job.suspend ? "suspended" : "not suspended"}`
                  ),
                  h.p.children(
                    `Last schedule ${job.lastScheduleTime ?? "not reported"} · last success ${job.lastSuccessfulTime ?? "not reported"}`
                  ),
                  h.p.children(
                    `${job.activeJobs.length} active Job reference(s)`
                  )
                )
            )
          )
        : h.p
            .attrs({ role: "status" })
            .children(
              inventory.cronJobStatus === "live"
                ? "No CronJobs reported."
                : "CronJob inventory unavailable; observed Events remain below."
            ),
    ];
  }
);
