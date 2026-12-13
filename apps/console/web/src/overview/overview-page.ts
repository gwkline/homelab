import type { MachinesWatch } from "@homelab/api/machines";
import { PageHeader } from "@homelab/design/PageHeader";
import { Sparkline } from "@homelab/design/Sparkline";
import type { SparklineState } from "@homelab/design/Sparkline";
import { Component } from "effect/ui";

import type { Reading } from "../data/reading.ts";
import { readStream } from "../data/reading.ts";
import { MachineQueries } from "../machines/queries.ts";
import { AppRoute } from "../registry/routes.ts";
import { meanUsage } from "./capacity.ts";
import { OverviewDef } from "./overview-page-def.ts";

import "./overview.css";

const freshnessOf = (reading: Reading<MachinesWatch>): string => {
  if (reading.state === "connecting") {
    return "Connecting to machine feed…";
  }
  if (reading.state === "down" || reading.state === "reconnecting") {
    return `Machine feed unavailable · last updated ${reading.asOf ?? "unknown"}`;
  }
  if (reading.state === "denied") {
    return "Machine feed access denied";
  }
  return `Live · updated ${reading.asOf ?? "time unknown"}`;
};

const capacityHref = (field: "cpu" | "memory" | "disk") =>
  AppRoute.Machines.href({
    search: { capacity: field, dir: "desc", sort: field },
  });

const capacitySegments = [
  { color: "var(--info)", field: "cpuPercent", label: "CPU", sort: "cpu" },
  {
    color: "var(--accent)",
    field: "memoryPercent",
    label: "Memory",
    sort: "memory",
  },
  { color: "var(--warn)", field: "diskPercent", label: "Disk", sort: "disk" },
] as const;

const percent = (value: number | null): string =>
  value === null ? "Unavailable" : `${Math.round(value)}%`;

export const historyState = (
  samples: readonly { readonly at: number; readonly value: number }[],
  stale: boolean
) => {
  const ordered = samples.toSorted((left, right) => left.at - right.at);
  let state: SparklineState;
  if (ordered.length === 0) {
    state = stale ? { _tag: "unavailable" } : { _tag: "no-data" };
  } else {
    state = { _tag: "ok", readings: ordered.map((sample) => sample.value) };
  }
  return {
    readings: ordered.map((sample) => sample.value),
    stale,
    state,
  };
};

const historyCaption = (
  label: string,
  stale: boolean,
  state: SparklineState
): string => {
  if (label === "Disk") {
    return "History unavailable: no cluster capacity denominator is available for the existing disk readings.";
  }
  if (stale) {
    return "Trend query failed; showing the last successful samples.";
  }
  if (state._tag === "no-data") {
    return "No samples available.";
  }
  if (state._tag === "unavailable") {
    return "Trend unavailable.";
  }
  return "Percent of total cluster capacity.";
};

const diskHistoryState: SparklineState = { _tag: "unavailable" };

const Overview = OverviewDef.make({
  init: () => ({ version: 1 }),
  update: { Noop: ($) => $.model },
  view: (h, _model) => {
    const reading = readStream(h.queries.machines);
    const watch = reading.data;
    const cpuHistory = historyState(
      watch?.usageTrend.cpu ?? [],
      watch?.usageTrend.cpuStale ?? false
    );
    const diskHistory = historyState([], false);
    const memoryHistory = historyState(
      watch?.usageTrend.memory ?? [],
      watch?.usageTrend.memoryStale ?? false
    );
    const ready = watch?.machines.filter((machine) => machine.ready).length;
    const total = watch?.machines.length;
    const usage = new Map(
      (watch?.usage ?? []).map((entry) => [entry.name, entry])
    );
    const values = capacitySegments.map(({ field }) =>
      meanUsage([...usage.values()], field)
    );
    const ringStops = values.flatMap((value, index) => {
      const start = (index * 100) / 3;
      const end = ((index + 1) * 100) / 3;
      const measuredEnd =
        value === null ? start : start + ((end - start) * value) / 100;
      return value === null
        ? [`var(--surface-muted) ${start}% ${end}%`]
        : [
            `${capacitySegments[index]?.color ?? "var(--surface-muted)"} ${start}% ${measuredEnd}%`,
            `var(--surface-muted) ${measuredEnd}% ${end}%`,
          ];
    });
    return h.section.class("page", "overview-page").children(
      PageHeader(h, { title: h.props.title }),
      h.p
        .class("overview-freshness")
        .attrs({ role: "status" })
        .children(freshnessOf(reading)),
      watch === null
        ? h.section
            .class("overview-unavailable")
            .attrs({ "aria-label": "Cluster overview unavailable" })
            .children(
              h.h2.children("Waiting for cluster data"),
              h.p.children(
                "Machine totals and capacity appear when the shared machine feed responds. No missing readings are treated as zero."
              )
            )
        : h.div.class("overview-grid").children(
            h.section
              .class("overview-total")
              .attrs({ "aria-label": "Machine readiness" })
              .children(
                h.span.class("overview-eyebrow").children("MACHINE FLEET"),
                h.p
                  .class("overview-count")
                  .children(
                    ready === undefined ? "Unavailable" : `${ready} / ${total}`
                  ),
                h.p.children("ready machines"),
                h.p
                  .attr("role", "status")
                  .children("Service inventory isn't included in this trial."),
                h.a
                  .attr("href", AppRoute.Machines.href())
                  .children("View machines →")
              ),
            h.section
              .class("capacity-card")
              .attrs({ "aria-labelledby": "capacity-title" })
              .children(
                h.div
                  .class("capacity-copy")
                  .children(
                    h.span
                      .class("overview-eyebrow")
                      .children(
                        watch.usageUnavailable
                          ? "STALE CAPACITY"
                          : "LIVE CAPACITY"
                      ),
                    h.h2
                      .attr("id", "capacity-title")
                      .children("Cluster utilization"),
                    h.p.children(
                      watch.usageUnavailable
                        ? `Metrics feed unavailable · last successful readings ${watch.usageLastUpdatedAt ?? "unknown"}`
                        : "Mean of measured machine readings. Missing metrics remain unavailable."
                    )
                  ),
                h.div
                  .class("capacity-ring")
                  .attrs({
                    "aria-label": `Capacity readings: ${capacitySegments
                      .map(
                        ({ label }, index) =>
                          `${label} ${percent(values[index] ?? null)}`
                      )
                      .join(", ")}`,
                    role: "img",
                    style: `background: conic-gradient(from -90deg, ${ringStops.join(", ")})`,
                  })
                  .children(
                    h.div
                      .class("capacity-ring-core")
                      .children(
                        h.span.class("overview-eyebrow").children("MEASURED"),
                        h.strong.children(
                          values.some((value) => value !== null)
                            ? `${values.filter((value) => value !== null).length} / 3`
                            : "—"
                        ),
                        h.span.children("signals")
                      )
                  ),
                h.div.class("capacity-legend").children(
                  capacitySegments.map(({ label, sort }, index) =>
                    h.a
                      .key(label)
                      .attr("href", capacityHref(sort))
                      .class("capacity-link")
                      .children(
                        h.span.class("capacity-dot", `capacity-dot-${sort}`),
                        h.span.children(label),
                        h.strong.children(percent(values[index] ?? null))
                      )
                  )
                ),
                h.p
                  .class("capacity-text")
                  .children(
                    "Text summary: ",
                    capacitySegments
                      .map(
                        ({ label }, index) =>
                          `${label}: ${percent(values[index] ?? null)}`
                      )
                      .join(" · ")
                  )
              )
          ),
      h.section
        .class("history-card")
        .attrs({ "aria-labelledby": "history-title" })
        .children(
          h.div
            .class("history-heading")
            .children(
              h.div.children(
                h.span.class("overview-eyebrow").children("LAST 6 HOURS"),
                h.h2.attr("id", "history-title").children("Cluster history")
              ),
              h.p.children("Capacity-weighted usage · 5-minute samples")
            ),
          h.div.class("history-grid").children(
            [
              { history: cpuHistory, label: "CPU" },
              { history: memoryHistory, label: "Memory" },
              {
                history: {
                  ...diskHistory,
                  state: diskHistoryState,
                },
                label: "Disk",
              },
            ].map(({ label, history }) =>
              h.div
                .key(label)
                .class("history-series")
                .children(
                  h.div
                    .class("history-series-heading")
                    .children(
                      h.h3.children(label),
                      h.span.children(
                        history.readings.length > 0
                          ? `${Math.round(history.readings.at(-1) ?? 0)}%`
                          : "—"
                      )
                    ),
                  Sparkline(h, {
                    label: `${label} usage over the last six hours${history.stale ? ", last successful samples shown" : ""}`,
                    state: history.state,
                  }),
                  h.p
                    .class("history-caption")
                    .children(
                      historyCaption(label, history.stale, history.state)
                    )
                )
            )
          )
        )
    );
  },
});

export const OverviewPageLive = Overview.pipe(
  Component.provide(MachineQueries)
);
