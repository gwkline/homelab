import type { JobInventory } from "@homelab/api/jobs";
import { Icon } from "@homelab/design/Icon";
import type { Html } from "effect/ui/html";

import { AppRoute } from "../registry/routes.ts";
import { jobOutcome } from "./job-runs.ts";

export const recentRunLimit = 8;
export const runHref = (job: JobInventory) =>
  AppRoute.Job.href({
    params: { kind: "Job", name: job.name, namespace: job.namespace },
    search: job.uid ? { uid: job.uid } : {},
  });

const marks = { Failed: "x", Running: "clock", Succeeded: "check" } as const;

export const runStrip = <M>(h: Html.H<M>, runs: readonly JobInventory[]) =>
  h.div
    .class("run-strip")
    .attrs({ "aria-label": "Recent runs, oldest first", role: "group" })
    .children(
      ...runs
        .slice(0, recentRunLimit)
        .toReversed()
        .map((job) => {
          const outcome = jobOutcome(job);
          const label = `${job.name} · ${outcome}`;
          return h.a
            .key(job.uid ?? job.name)
            .attrs({
              "aria-label": label,
              "data-outcome": outcome,
              href: runHref(job),
              title: label,
            })
            .children(
              outcome === "Result unknown"
                ? "?"
                : Icon(h, { name: marks[outcome] }),
              runs.length <= 2 ? h.span.children(outcome) : null
            );
        })
    );
