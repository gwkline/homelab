import type { MachinesWatch } from "@homelab/api/machines";
import { PageHeader } from "@homelab/design/PageHeader";
import { Layer } from "effect";
import { Component } from "effect/ui";
import type { Html } from "effect/ui/html";

import { readStream } from "../data/reading.ts";
import { JobsClientLive } from "../jobs/jobs-client.ts";
import { WatchBatch } from "../jobs/jobs-queries.ts";
import { MachineQueries } from "../machines/queries.ts";
import { AppRoute } from "../registry/routes.ts";
import {
  WatchWorkloads,
  WorkloadsClientLive,
} from "../workloads/workloads-queries.ts";
import { meanUsage } from "./capacity.ts";
import { appAndJobAttention } from "./overview-attention.ts";
import { historyPanel } from "./overview-history-panel.ts";
import { OverviewDef, OverviewMessage } from "./overview-page-def.ts";

import "./overview.css";

const capacityHref = (field: "cpu" | "memory") =>
  AppRoute.Machines.href({
    search: { capacity: field, dir: "desc", sort: field },
  });

const capacitySegments = [
  { field: "cpuPercent", label: "CPU", sort: "cpu" },
  { field: "memoryPercent", label: "Memory", sort: "memory" },
] as const;

const percent = (value: number | null): string =>
  value === null ? "Unavailable" : `${Math.round(value)}%`;

const machinePanel = <M>(
  h: Html.H<M>,
  watch: MachinesWatch,
  current: boolean
) => {
  const { machines } = watch;
  const readyCount = machines.filter((machine) => machine.ready).length;
  const notReady = machines.filter((machine) => !machine.ready);
  let attention;
  if (notReady.length > 0) {
    attention = h.div
      .class("overview-attention")
      .attrs({ role: current ? "status" : undefined })
      .children(
        h.strong.children(
          current
            ? `${notReady.length} ${notReady.length === 1 ? "machine" : "machines"} not ready`
            : `${notReady.length} ${notReady.length === 1 ? "machine" : "machines"} last reported not ready`
        ),
        h.ul.children(
          ...notReady.slice(0, 3).map((machine) => {
            const ready = machine.conditions?.find(
              (condition) => condition.type === "Ready"
            );
            return h.li
              .key(machine.name)
              .children(
                h.a
                  .attr(
                    "href",
                    AppRoute.Machine.href({ params: { name: machine.name } })
                  )
                  .children(machine.name),
                ` · ${ready?.reason ?? `Ready=${ready?.status ?? "False"}`}`
              );
          })
        ),
        notReady.length > 3 ? h.p.children(`${notReady.length - 3} more`) : null
      );
  } else {
    const text = current
      ? "No machines currently need attention."
      : "Current readiness is unknown while the feed reconnects.";
    attention = h.p.class("overview-attention-clear").children(text);
  }
  return h.section
    .class("overview-panel", "overview-fleet")
    .attrs({ "aria-labelledby": "fleet-heading" })
    .children(
      h.div
        .class("overview-panel-heading")
        .children(
          h.div.children(
            h.span.class("overview-eyebrow").children("FLEET"),
            h.h2.attr("id", "fleet-heading").children("Machines")
          ),
          h.a.attr("href", AppRoute.Machines.href()).children("View all")
        ),
      h.p
        .class("overview-fleet-count")
        .children(
          current ? `${readyCount} ready` : `${machines.length} observed`
        ),
      h.p
        .class("overview-fleet-label")
        .children(
          current
            ? `of ${machines.length} machines`
            : "last observed · status may be stale"
        ),
      attention
    );
};

const capacityPanel = <M>(h: Html.H<M>, watch: MachinesWatch) => {
  const usage = new Map(watch.usage.map((entry) => [entry.name, entry]));
  const values = capacitySegments.map(({ field }) =>
    meanUsage([...usage.values()], field)
  );
  return h.section
    .class("overview-panel", "capacity-card")
    .attrs({ "aria-labelledby": "capacity-title" })
    .children(
      h.div
        .class("overview-panel-heading")
        .children(
          h.div.children(
            h.span
              .class("overview-eyebrow")
              .children(watch.usageUnavailable ? "LAST READING" : "CAPACITY"),
            h.h2.attr("id", "capacity-title").children("Compute utilization")
          ),
          h.a.attr("href", AppRoute.Machines.href()).children("Machines")
        ),
      h.p
        .class("overview-subtitle")
        .children(
          watch.usageUnavailable
            ? "Last successful mean per-machine readings."
            : "Mean utilization across machines."
        ),
      h.div
        .class("capacity-rows")
        .attrs({
          "aria-label": "Average CPU and memory utilization by capacity",
        })
        .children(
          capacitySegments.map(({ label, sort }, index) => {
            const value = values[index] ?? null;
            const available =
              value === null
                ? "remaining unavailable"
                : `${Math.max(0, Math.round(100 - value))}% available`;
            const width = value === null ? undefined : `width: ${value}%`;
            return h.a
              .key(label)
              .attr("href", capacityHref(sort))
              .class("capacity-row")
              .children(
                h.span.class("capacity-row-label").children(label),
                h.div
                  .attrs({ "aria-hidden": "true", class: "capacity-track" })
                  .children(
                    h.span
                      .class("capacity-fill", `capacity-fill-${sort}`)
                      .attrs({ style: width })
                  ),
                h.strong.children(percent(value)),
                h.span.class("capacity-row-available").children(available)
              );
          })
        ),
      h.details
        .class("overview-technical-note")
        .children(
          h.summary.children("About these readings"),
          h.p.children(
            "Machine capacity and PVC claim utilization are separate observations; claim readings are not physical disk totals."
          )
        )
    );
};

const Overview = OverviewDef.make({
  init: () => ({ hover: null, version: 1 }),
  update: {
    Hovered: ($, { at, chart }) =>
      $.evolve({ hover: at === null ? null : { at, chart } }),
    Noop: ($) => $.model,
  },
  view: (h, model) => {
    const reading = readStream(h.queries.machines);
    const workloadReading = readStream(h.queries.workloads);
    const batchReading = readStream(h.queries.batch);
    const watch = reading.data;
    const current = reading.state === "live" && watch?.status === "live";
    return h.section.class("page", "overview-page").children(
      PageHeader(h, { title: h.props.title }),
      watch === null
        ? h.section
            .class("overview-unavailable")
            .attrs({ "aria-label": "Cluster overview unavailable" })
            .children(
              h.h2.children("Cluster status is unavailable"),
              h.p.children(
                reading.state === "denied"
                  ? "Machine inventory access is denied. Status and capacity are unknown."
                  : "Machine inventory is connecting. Status and capacity will appear when the feed responds."
              ),
              appAndJobAttention(
                h,
                workloadReading.data,
                workloadReading.state === "live" &&
                  workloadReading.data?.deploymentStatus === "live",
                batchReading.data,
                batchReading.state === "live" &&
                  batchReading.data?.jobStatus === "live"
              )
            )
        : h.div.class("overview-section-stack").children(
            h.div
              .class("overview-grid")
              .children(
                machinePanel(h, watch, current),
                capacityPanel(h, watch)
              ),
            appAndJobAttention(
              h,
              workloadReading.data,
              workloadReading.state === "live" &&
                workloadReading.data?.deploymentStatus === "live",
              batchReading.data,
              batchReading.state === "live" &&
                batchReading.data?.jobStatus === "live"
            ),
            historyPanel(h, watch, model.hover, (at, chart) =>
              OverviewMessage.Hovered({ at, chart })
            )
          )
    );
  },
});

export const OverviewPageLive = Overview.pipe(
  Component.provide(
    Layer.mergeAll(
      MachineQueries,
      WatchBatch.layer.pipe(Layer.provide(JobsClientLive)),
      WatchWorkloads.layer.pipe(Layer.provide(WorkloadsClientLive))
    )
  )
);
