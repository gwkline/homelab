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

const runMark = <M>(h: Html.H<M>, job: JobInventory, named: boolean) => {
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
      outcome === "Result unknown" ? "?" : Icon(h, { name: marks[outcome] }),
      named ? h.span.children(outcome) : null
    );
};

export const runStrip = <M>(h: Html.H<M>, runs: readonly JobInventory[]) =>
  h.div
    .class("run-strip")
    .attrs({ "aria-label": "Recent runs, oldest first", role: "group" })
    .children(
      ...runs
        .slice(0, recentRunLimit)
        .toReversed()
        .map((job) => runMark(h, job, runs.length <= 2))
    );

const runLaneSlots = 12;

export interface RunWindow {
  readonly end: number;
  readonly start: number;
}

const startedAt = (job: JobInventory) =>
  new Date(job.startTime ?? job.created).getTime();

// The window ends at the last observation, so a schedule that stopped
// running shows as empty space rather than filling the axis.
export const runWindow = (
  jobs: readonly JobInventory[],
  lastUpdatedAt: string | null
): RunWindow | null => {
  const times = jobs.map(startedAt).filter(Number.isFinite);
  if (!times.length) {
    return null;
  }
  const observed = new Date(lastUpdatedAt ?? "").getTime();
  return {
    end: Math.max(...times, Number.isFinite(observed) ? observed : 0),
    start: Math.min(...times),
  };
};

export const runSlot = (time: number, { end, start }: RunWindow) =>
  end > start && Number.isFinite(time)
    ? Math.min(
        runLaneSlots,
        Math.floor(((time - start) / (end - start)) * runLaneSlots) + 1
      )
    : runLaneSlots;

// Runs that share a slot stack instead of overlapping.
export const runLane = <M>(
  h: Html.H<M>,
  runs: readonly JobInventory[],
  window: RunWindow
) =>
  h.div
    .class("run-strip", "run-lane")
    .attrs({ "aria-label": "Recent runs, oldest first", role: "group" })
    .children(
      ...runs
        .slice(0, recentRunLimit)
        .toReversed()
        .map((job) =>
          h.span
            .key(job.uid ?? job.name)
            .style({ gridColumn: String(runSlot(startedAt(job), window)) })
            .children(runMark(h, job, false))
        )
    );
