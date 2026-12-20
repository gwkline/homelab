import { TimeSeriesChart } from "@homelab/design/TimeSeriesChart";
import { Layer } from "effect";
import { Command, Component, Router } from "effect/ui";

import { readQuery } from "../data/reading.ts";
import { AppRoute } from "../registry/routes.ts";
import { GetLocalDiskInventory } from "./get-local-disk-inventory.ts";
import { LocalDiskClient, LocalDiskTransport } from "./local-disk-client.ts";
import { FilesystemCapacity } from "./local-disk-filesystem-section.ts";
import {
  LocalDiskMessage as Message,
  LocalDiskPageDef as Def,
} from "./local-disk-page-def.ts";
import {
  deltaOf,
  directoriesOf,
  localDiskSummary,
  localDiskStateText,
  measurementValue,
  rangeOf,
} from "./local-disk-projections.ts";
import { spaceMap } from "./space-map.ts";
import { formatBytes } from "./storage-number-format.ts";

const Page = Def.make({
  init: () => ({ hoverAt: null }),
  update: {
    ChangedSort: ($, { value }) => {
      const { route } = $.props;
      if (route._tag !== "Storage") {
        return $.model;
      }
      const dir =
        route.search.diskSort === value && route.search.diskDir === "desc"
          ? "asc"
          : "desc";
      return $.run(
        Router.patchSearch(AppRoute, route, {
          diskDir: dir,
          diskSort: value,
        }).pipe(Command.asNoop)
      );
    },
    Hovered: ($, { at }) => $.evolve({ hoverAt: at }),
    Selected: ($, { id }) => {
      const { route } = $.props;
      return route._tag === "Storage"
        ? $.run(
            Router.patchSearch(AppRoute, route, { disk: id }).pipe(
              Command.asNoop
            )
          )
        : $.model;
    },
  },
  // slop: availability, capacity, sorting, and selected history share one lazy panel projection.
  view: (h, model) => {
    const { route } = h.props;
    const reading = readQuery(h.queries.inventory);
    const inventory = reading.data;
    if (inventory === null) {
      return h.details
        .class("storage-local-disk")
        .children(
          h.summary.children(
            reading.state === "down"
              ? "Host storage unavailable"
              : "Loading host storage status…"
          ),
          h.section
            .class("storage-local-disk-content")
            .children(
              h.h2.children("Host storage details"),
              h.p
                .attrs({ role: reading.state === "down" ? "alert" : "status" })
                .children(
                  reading.state === "down"
                    ? "Filesystem usage source unavailable. Reload to retry."
                    : "Loading filesystem usage observations…"
                )
            )
        );
    }
    const search = route._tag === "Storage" ? route.search : undefined;
    const diskSort = search?.diskSort ?? "growth";
    const selected = inventory.measurements.find(
      ({ id, kind }) => id === search?.disk && kind !== "filesystem"
    );
    const filesystems = inventory.measurements.filter(
      ({ kind }) => kind === "filesystem"
    );
    const directories = directoriesOf(inventory.measurements, route);
    const filesystemSeries = filesystems.flatMap((measurement) =>
      measurement.samples.length === 0
        ? []
        : [{ label: measurement.label, points: measurement.samples }]
    );
    const selectedSeries = selected?.samples.length
      ? [
          {
            label: `${selected.kind} · ${selected.label}`,
            points: selected.samples,
          },
        ]
      : [];
    return h.details
      .class("storage-local-disk")
      .attrs({ open: selected === undefined ? undefined : "" })
      .children(
        h.summary.children(
          reading.state === "down"
            ? "Host storage updates paused · last known readings"
            : localDiskSummary[inventory.state]
        ),
        h.section.class("storage-local-disk-content").children(
          h.h2.children("Host storage details"),
          h.p
            .attrs({ role: inventory.state === "failed" ? "alert" : "status" })
            .children(localDiskStateText[inventory.state]),
          h.details.children(
            h.summary.children("Scope and limits"),
            h.p.children(
              inventory.state === "unconfigured"
                ? "No host paths are scanned. Physical SSD identity is unsupported. Enabling scans would require reviewed roots, mount boundaries, bounded scans and safe Git object handling."
                : "Host filesystems can include application data. Adding these readings to volume usage would double count space. Physical SSD identity is unsupported."
            )
          ),
          inventory.observedAt === null
            ? h.p.children("Sample time unavailable.")
            : h.p.children(
                `Inventory observed ${new Date(inventory.observedAt).toLocaleString()}.`
              ),
          spaceMap(
            h,
            directories.map((item) => ({
              bytes: item.complete ? (item.usedBytes ?? 0) : 0,
              href: AppRoute.Storage.href({
                search: { ...search, disk: item.id },
              }),
              label: item.label,
            })),
            "Measured folders"
          ),
          FilesystemCapacity(
            h,
            filesystems,
            filesystemSeries,
            model.hoverAt,
            rangeOf(route),
            (at) => Message.Hovered({ at })
          ),
          directories.length === 0
            ? null
            : h.section
                .attrs({ "aria-label": "Directory and worktree size history" })
                .children(
                  h.h3.children("Directory and Git worktree sizes"),
                  h.p.children(
                    "Sizes count file lengths and exclude shared Git objects. These files already occupy space on the host."
                  ),
                  h.div.class("storage-sort").children(
                    h.button
                      .attrs({
                        "aria-pressed":
                          diskSort === "growth" ? "true" : "false",
                        type: "button",
                      })
                      .on("click", Message.ChangedSort({ value: "growth" }))
                      .children("Sort by observed change"),
                    h.button
                      .attrs({
                        "aria-pressed": diskSort === "label" ? "true" : "false",
                        type: "button",
                      })
                      .on("click", Message.ChangedSort({ value: "label" }))
                      .children("Sort by name")
                  ),
                  h.div
                    .class("storage-table-wrap", "storage-directories")
                    .attrs({
                      "aria-label": "Directory sizes",
                      role: "region",
                      tabindex: "0",
                    })
                    .children(
                      // ui-table: Directory sizes use a labelled scroll region to keep full paths and deltas together.
                      h.table
                        .class("storage-table")
                        .attrs({
                          "aria-label": "Observed directory and worktree sizes",
                        })
                        .children(
                          h.thead.children(
                            h.tr.children(
                              h.th.attrs({ scope: "col" }).children("Scope"),
                              h.th.attrs({ scope: "col" }).children("Size"),
                              h.th
                                .attrs({ scope: "col" })
                                .children("Change in period"),
                              h.th
                                .attrs({ scope: "col" })
                                .children("Last sample")
                            )
                          ),
                          h.tbody.children(
                            ...directories.map((measurement) => {
                              const delta = deltaOf(measurement);
                              const last = measurement.samples.at(-1);
                              return h.tr.children(
                                h.th.attrs({ scope: "row" }).children(
                                  h.a
                                    .attrs({
                                      href: AppRoute.Storage.href({
                                        search: {
                                          ...search,
                                          disk: measurement.id,
                                          range: rangeOf(route),
                                        },
                                      }),
                                    })
                                    .children(
                                      `${measurement.kind} · ${measurement.label}`
                                    )
                                ),
                                h.td.children(measurementValue(measurement)),
                                h.td.children(
                                  delta === undefined
                                    ? "Unknown · fewer than two samples or incomplete"
                                    : `${delta.bytes >= 0 ? "+" : ""}${formatBytes(delta.bytes)} · ${delta.percent === null ? "percentage unavailable" : `${delta.percent >= 0 ? "+" : ""}${delta.percent.toFixed(1)}%`}`
                                ),
                                h.td.children(
                                  last === undefined
                                    ? "Unknown"
                                    : new Date(last.at).toLocaleString()
                                )
                              );
                            })
                          )
                        )
                    ),
                  selected === undefined
                    ? null
                    : h.section
                        .class("storage-detail")
                        .attrs({ "aria-labelledby": "local-disk-detail-title" })
                        .children(
                          h.div.class("storage-detail-heading").children(
                            h.h3
                              .attrs({ id: "local-disk-detail-title" })
                              .children(`${selected.kind} · ${selected.label}`),
                            h.a
                              .attrs({
                                href: AppRoute.Storage.href({
                                  search: {
                                    ...search,
                                    disk: undefined,
                                  },
                                }),
                              })
                              .children("Close directory detail")
                          ),
                          h.p.children(
                            `Observed file size: ${measurementValue(selected)}. This does not measure Git common objects or allocated blocks.`
                          ),
                          TimeSeriesChart(h, {
                            format: formatBytes,
                            hoverAt: model.hoverAt,
                            onHover: (at) => Message.Hovered({ at }),
                            series: selectedSeries,
                            subject: `${selected.kind} size over ${rangeOf(route)}`,
                            unavailable:
                              selectedSeries.length === 0
                                ? "No size history samples for this scope."
                                : undefined,
                          })
                        )
                )
        )
      );
  },
});

export const LocalDiskPanelLive = Page.pipe(
  Component.provide(
    GetLocalDiskInventory.layer.pipe(
      Layer.provide(
        LocalDiskClient.layer.pipe(Layer.provide(LocalDiskTransport))
      )
    )
  )
);
