// One machine's page: the facts from Kubernetes, the load charts over
// the metrics window, and the pods scheduled there. Every panel
// degrades independently and says which state it is in — a metrics
// outage dims the charts but the facts still answer, an unknown
// machine says so instead of rendering an empty page.
import { MachineHistoryError } from "@homelab/api/machines";
import { DataTable } from "@homelab/design/DataTable";
import { Freshness, PageHeader } from "@homelab/design/Page";
import { Data } from "@homelab/design/Text";
import type { Machine } from "@homelab/domain/machine";
import type { PodSummary } from "@homelab/domain/pod";
import { AsyncResult } from "effect/reactivity";
import { Component } from "effect/ui";
import type { Html } from "effect/ui/html";
import type { Input } from "effect/ui/View";

import { AppRoute } from "../registry/routes.ts";
import type { PodSort } from "./machine-page-def.ts";
import {
  MachineMessage,
  MachinePageDef,
  ageOf,
  chartPanel,
  gib,
  machineOrNull,
  podOrder,
  podStatusData,
  scaled,
} from "./machine-page-def.ts";
import { MachineQueries } from "./queries.ts";

// The Kubernetes facts, straight from the fold's machine record.
const Facts = MachinePageDef.fragment(
  (h, machine: Machine, asOf: string | null) =>
    h.section
      .attrs({ "aria-label": `Facts for ${machine.name}` })
      .class("panel")
      .children(
        h.div
          .class("panel-header")
          .children(h.h2.class("panel-title").children("Facts")),
        h.dl.class("panel-body facts").children(
          fact(h, "Address", machine.internalIp ?? "—"),
          fact(h, "Role", machine.roles.join(", ") || "—"),
          fact(h, "Kubelet", machine.kubeletVersion),
          fact(h, "Kernel", machine.kernelVersion),
          fact(h, "OS", `${machine.os} (${machine.arch})`),
          ...fact(h, "Cores", Data(h, machine.cpuCores)),
          ...fact(h, "Memory", Data(h, gib(machine.memoryBytes))),
          ...fact(h, "Pods", Data(h, `${machine.podCapacity} capacity`)),
          ...fact(
            h,
            "Created",
            h.span
              .class("data")
              .attrs({ title: machine.created })
              .children(
                `${new Date(machine.created).toLocaleDateString()} (${ageOf(machine.created, asOf)})`
              )
          )
        )
      )
);

// One dt/dd pair; the caller spreads it into the facts list.
const fact = <M>(h: Html.H<M>, label: string, value: Input<M>) =>
  [h.dt.children(label), h.dd.children(value)] as const;

// The three load charts: CPU and memory in use as percent of this
// machine's capacity, disk as percent of its volumes'. The typed load
// states say which degraded mode the reader is looking at instead of
// drawing zeroes; capacity of zero means the charts cannot be scaled
// honestly and say that instead.
const Load = MachinePageDef.fragment((h, machine: string) =>
  AsyncResult.match(h.queries.machines, {
    // The page renders this fragment once the envelope holds the
    // machine; these arms cover the envelope arriving late or dying.
    onFailure: () =>
      h.p.attr("role", "status").children("Waiting for the machine's facts…"),
    onInitial: () =>
      h.p.attr("role", "status").children("Reading this machine's load…"),
    onSuccess: ({ value: watch }) => {
      const record = machineOrNull(watch, machine);
      const capacity = {
        bytes: record?.memoryBytes ?? 0,
        cores: record?.cpuCores ?? 0,
      };
      return AsyncResult.match(h.queries.load, {
        onFailure: (error) =>
          error instanceof MachineHistoryError
            ? h.p
                .attr("role", "alert")
                .children(
                  `"${machine}" is not one of this cluster's machines — it may have been removed.`
                )
            : h.p
                .attr("role", "alert")
                .children("The load query failed; try again."),
        onInitial: () =>
          h.p.attr("role", "status").children("Reading this machine's load…"),
        onSuccess: ({ value }) => {
          if (value._tag === "unavailable") {
            return h.p
              .attr("role", "status")
              .children(
                "Metrics are unavailable right now — the facts below are still live."
              );
          }
          if (value._tag === "no-data") {
            return h.p
              .attr("role", "status")
              .children("No samples for this machine in the metrics store.");
          }
          // CPU and memory histories arrive as cores and bytes; disk
          // already arrives as percent. Zero capacity cannot be scaled
          // and the chart says so instead of inventing numbers.
          return h.div.class("charts").children(
            chartPanel(
              h,
              "CPU",
              scaled(value.cpuHistory, capacity.cores),
              "CPU in use, percent of capacity"
            ),
            chartPanel(
              h,
              "Memory",
              scaled(value.memoryHistory, capacity.bytes),
              "Memory in use, percent of capacity"
            ),
            // Disk history is already a percent; scaling it would
            // multiply the axis into nonsense.
            chartPanel(
              h,
              "Disk",
              value.diskHistory,
              "Disk in use, percent of volume capacity"
            )
          );
        },
      });
    },
  })
);

// The pods table reuses the design package's table: same header
// semantics, same hover, no page-specific table CSS.
const Pods = MachinePageDef.fragment(
  (h, sort: { column: PodSort; dir: "asc" | "desc" } | undefined) =>
    AsyncResult.match(h.queries.pods, {
      onFailure: () => h.p.attr("role", "alert").children("Pods unavailable."),
      onInitial: () => h.p.attr("role", "status").children("Loading pods…"),
      onSuccess: ({ value }) =>
        h.section
          .attrs({ "aria-label": "Pods on this machine" })
          .class("panel")
          .children(
            h.div
              .class("panel-header")
              .children(h.h2.class("panel-title").children("Pods")),
            h.div.class("panel-body").children(
              // The page header already states the fold's status; this
              // line appears only when the PODS watch itself degrades.
              value.status === "live" ? null : Freshness(h, value),
              value.pods.length === 0
                ? h.p.attr("role", "status").children("Nothing scheduled here.")
                : DataTable(h, {
                    caption: "Pods on this machine",
                    columns: [
                      { key: "name", label: "Pod" },
                      { key: "namespace", label: "Namespace" },
                      { key: "phase", label: "Phase" },
                      { key: "restarts", label: "Restarts" },
                    ],
                    empty: "Nothing scheduled here.",
                    onSortColumn: (key) =>
                      MachineMessage.PressedSort({ column: key }),
                    row: (
                      rowH,
                      {
                        row: pod,
                      }: { readonly index: number; readonly row: PodSummary }
                    ) =>
                      rowH.tr.key(`${pod.namespace}/${pod.name}`).children(
                        rowH.td.children(pod.name),
                        rowH.td.children(pod.namespace),
                        rowH.td.children(
                          rowH.span
                            .attrs({ "data-status": podStatusData(pod) })
                            .class("status")
                            .children(
                              h.span
                                .class("status-dot")
                                .attrs({ "aria-hidden": "true" }),
                              pod.waitingReason ?? pod.phase
                            )
                        ),
                        h.td.children(Data(h, pod.restarts))
                      ),
                    rowKey: (pod) => `${pod.namespace}/${pod.name}`,
                    rows: [...value.pods].toSorted(
                      sort === undefined
                        ? undefined
                        : podOrder(sort.column, sort.dir)
                    ),
                  })
            )
          ),
    })
);

const MachinePage = MachinePageDef.make({
  init: () => ({}),
  update: {
    PressedSort: ($, { column }) => ({
      ...$.model,
      podDir:
        $.model.podSort === column && $.model.podDir === "asc" ? "desc" : "asc",
      podSort: column,
    }),
  },
  view: (h, model) =>
    h.section
      .attrs({ "aria-label": `Machine ${h.props.machine}` })
      .class("page")
      .children(
        PageHeader(h, {
          actions: h.a
            .attr("href", AppRoute.Machines.href())
            .class("back-link")
            .children("All machines"),
          title: h.props.machine,
        }),
        // The machine record decides between the page and its
        // not-found state; the load query independently reports an
        // unknown machine through its typed error.
        AsyncResult.match(h.queries.machines, {
          onFailure: () =>
            h.p.attr("role", "alert").children("The cluster is unreachable."),
          onInitial: () => h.p.attr("role", "status").children("Connecting…"),
          onSuccess: ({ value }) => {
            const machine = machineOrNull(value, h.props.machine);
            if (machine === null) {
              return h.p
                .attr("role", "alert")
                .children(
                  `"${h.props.machine}" is not one of this cluster's machines.`
                );
            }
            return [
              Freshness(h, value),
              Facts(h, machine, value.lastUpdatedAt),
              Load(h, h.props.machine),
              Pods(h, {
                column: model.podSort ?? "name",
                dir: model.podDir ?? "asc",
              }),
            ];
          },
        })
      ),
});

// The page owns its query layers; the entry owns only the transport.
export const MachinePageLive = MachinePage.pipe(
  Component.provide(MachineQueries)
);
