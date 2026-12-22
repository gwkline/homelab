import type { MachinesWatch } from "@homelab/api/machines";
import { PageLayout } from "@homelab/design/PageLayout";
import { Layer } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component } from "effect/ui";
import type { Html } from "effect/ui/html";

import { readStream } from "../data/reading.ts";
import { JobsClientLive } from "../jobs/jobs-client.ts";
import { WatchBatch } from "../jobs/jobs-queries.ts";
import { MachineQueries } from "../machines/queries.ts";
import { machineState } from "../machines/readiness.ts";
import { AppRoute } from "../registry/routes.ts";
import {
  WatchWorkloads,
  WorkloadsClientLive,
} from "../workloads/workloads-queries.ts";
import { meanUsage } from "./capacity.ts";
import { ExternalSecretsPanel } from "./external-secrets-panel.ts";
import { WatchExternalSecrets } from "./external-secrets-query.ts";
import { attentionPanel } from "./overview-attention.ts";
import { healthOf } from "./overview-health.ts";
import { historyPanel } from "./overview-history-panel.ts";
import { OverviewDef, OverviewMessage } from "./overview-page-def.ts";
import { PhotosCapacity, photosPanel } from "./photos-capacity.ts";
import { needsRecovery, recoveryPanel } from "./photos-recovery.ts";
import { photosService } from "./photos-service.ts";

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
  return h.section
    .class("overview-panel", "overview-fleet")
    .attrs({ "aria-labelledby": "fleet-heading" })
    .children(
      h.div
        .class("overview-panel-heading")
        .children(
          h.h2.attr("id", "fleet-heading").children("Machines"),
          h.a.attr("href", AppRoute.Machines.href()).children("View all")
        ),
      h.p
        .class("overview-subtitle")
        .children(
          current
            ? `${readyCount} ready out of ${machines.length}`
            : "Last observed · updates paused"
        ),
      h.div.class("overview-machines").children(
        ...machines.map((machine) =>
          h.a
            .key(machine.name)
            .attrs({
              "data-state": machineState(machine),
              href: AppRoute.Machine.href({ params: { name: machine.name } }),
            })
            .children(
              h.strong.children(machine.name),
              h.span.children(
                machineState(machine) === "Readiness unknown"
                  ? "Unknown"
                  : machineState(machine)
              )
            )
        )
      )
    );
};

const capacityPanel = <M>(
  h: Html.H<M>,
  watch: MachinesWatch,
  disconnected: boolean
) => {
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
          h.h2.attr("id", "capacity-title").children("Compute utilization")
        ),
      h.p
        .class("overview-subtitle")
        .children(
          watch.usageUnavailable || disconnected
            ? "Last known average across reporting machines."
            : "Current average across reporting machines."
        ),
      h.div
        .class("capacity-rows")
        .attrs({
          "aria-label": "Average machine usage",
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
            "Each reporting machine counts equally here. In the six-hour trends, larger machines contribute more in proportion to their capacity."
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
    const photos = AsyncResult.isSuccess(h.queries.photos)
      ? h.queries.photos.value
      : null;
    const apps =
      workloadReading.state === "live" &&
      workloadReading.data?.deploymentStatus === "live"
        ? workloadReading.data.deployments
        : null;
    const service = photosService(apps);
    const urgent = photos?.state === "pressure" || service.urgent;
    const recovery = photos?.recovery;
    const failed = needsRecovery(recovery);
    const watch = reading.data;
    const current = reading.state === "live" && watch?.status === "live";
    const health = healthOf({
      apps,
      jobs:
        batchReading.state === "live" && batchReading.data?.jobStatus === "live"
          ? batchReading.data.jobs
          : null,
      machines: current ? watch.machines : null,
    });
    return PageLayout(h, {
      body: h.div
        .class("overview-section-stack")
        .children(
          urgent ? photosPanel(h, photos, service) : null,
          failed ? recoveryPanel(h, recovery) : null,
          attentionPanel(h, health),
          urgent ? null : photosPanel(h, photos, service),
          failed ? null : recoveryPanel(h, recovery),
          ExternalSecretsPanel(h),
          watch
            ? h.div
                .class("overview-grid")
                .children(
                  machinePanel(h, watch, current),
                  capacityPanel(h, watch, reading.state === "down")
                )
            : null,
          watch
            ? historyPanel(
                h,
                watch,
                model.hover,
                (at, chart) => OverviewMessage.Hovered({ at, chart }),
                reading.state === "down"
              )
            : null
        ),
      layout: "dashboard",
      title: h.props.title,
    });
  },
});

export const OverviewPageLive = Overview.pipe(
  Component.provide(
    Layer.mergeAll(
      MachineQueries,
      PhotosCapacity.layer,
      WatchExternalSecrets.live,
      WatchBatch.layer.pipe(Layer.provide(JobsClientLive)),
      WatchWorkloads.layer.pipe(Layer.provide(WorkloadsClientLive))
    )
  )
);
