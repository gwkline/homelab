import type { JobInventory } from "@homelab/api/jobs";
import { Timeline } from "@homelab/design/Timeline";
import type { TimelineEvent } from "@homelab/design/Timeline";

import { AppRoute } from "../registry/routes.ts";
import {
  elapsedTime,
  jobOutcome,
  runDuration,
  runFailureReason,
} from "./job-runs.ts";
import { JobsPageDef } from "./jobs-page-def.ts";

const milestone = (
  label: string,
  kind: TimelineEvent["kind"],
  datetime: string | null
): (TimelineEvent & { at: number })[] => {
  if (!datetime) {
    return [];
  }
  const date = new Date(datetime);
  if (!Number.isFinite(date.getTime())) {
    return [];
  }
  return [
    { at: date.getTime(), datetime, kind, label, time: date.toLocaleString() },
  ];
};

const runTimeline = (job: JobInventory) => {
  const outcome = jobOutcome(job);

  const report = job.conditions.find(
    (c) => c.type === "Failed" && c.status === "True"
  )?.lastTransitionTime;
  const events = [
    ...milestone("Created", "neutral", job.created),
    ...milestone("Started", "info", job.startTime),
    ...milestone(
      "Completed",
      outcome === "Succeeded" ? "ok" : "neutral",
      job.completionTime
    ),
    ...milestone("Failure reported", "danger", report ?? null),
  ].toSorted((a, b) => a.at - b.at);
  // The failure notification may follow the process exit. It is not a completion timestamp.
  const elapsed = elapsedTime(job.startTime, report ?? null);
  const duration = runDuration(job);
  let timing: string | null = null;
  if (duration !== "Not reported") {
    timing = `Duration · ${duration}`;
  } else if (elapsed !== "Not reported") {
    timing = `Failure reported ${elapsed} after start`;
  }
  return { events, outcome, timing };
};

export const RunTimeline = JobsPageDef.fragment((h, job: JobInventory) => {
  const { events, outcome, timing } = runTimeline(job);
  const reason = runFailureReason(job);
  const schedule =
    job.ownerKind === "CronJob" && job.ownerName && job.ownerUid
      ? h.a
          .attr(
            "href",
            AppRoute.Job.href({
              params: {
                kind: "CronJob",
                name: job.ownerName,
                namespace: job.namespace,
              },
              search: { uid: job.ownerUid },
            })
          )
          .children(job.ownerName)
      : null;
  return h.section
    .class("run-timeline")
    .attrs({ "aria-label": "Run summary" })
    .children(
      h.div.children(
        h.div
          .class("run-heading")
          .children(
            h.h2.children(outcome),
            reason ? h.strong.children(reason) : null
          ),
        timing ? h.p.children(timing) : null,
        schedule ? h.p.children("Schedule · ", schedule) : null
      ),
      events.length
        ? Timeline(h, { events, label: "Run timeline" })
        : h.p.children("Run times unavailable.")
    );
});
