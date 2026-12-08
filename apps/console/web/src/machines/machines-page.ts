// The machines list: whole-envelope state from the fold, sortable by any
// column click, filterable by the search box, every view choice in the
// URL, virtualised so any cluster size scrolls smoothly, and honest
// about degraded modes — a reconnecting watch says so, a metrics outage
// blanks the usage columns rather than guessing zeroes.
import type { MachineUsage, MachinesWatch } from "@homelab/api/machines";
import { DataTable } from "@homelab/design/DataTable";
import { Freshness, PageHeader } from "@homelab/design/Page";
import { Data } from "@homelab/design/Text";
import type { Machine } from "@homelab/domain/machine";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Router } from "effect/ui";
import type { Html } from "effect/ui/html";

import { AppRoute } from "../routes.ts";
import type { SortColumn } from "./machines-page-def.ts";
import {
  MachinesMessage,
  MachinesPageDef,
  ageOf,
  gib,
  machineOrder,
  statusData,
  statusOf,
} from "./machines-page-def.ts";
import { MachineQueries } from "./queries.ts";

// A usage cell: the reading, or em-dash when this machine has none.
// Absence is the state; a zero would be a lie with a number's shape.
const UsageCell = <M>(
  h: Html.H<M>,
  machine: Machine,
  usage: ReadonlyMap<string, MachineUsage>,
  read: (entry: MachineUsage) => string
) => {
  const entry = usage.get(machine.name);
  return entry === undefined ? "—" : Data(h, read(entry));
};

export const MachinesPage = MachinesPageDef.make({
  init: () => ({}),
  update: {
    PressedSort: ($, { column }) => {
      const { route } = $.props;
      if (route._tag !== "Machines") {
        return $.model;
      }
      const dir =
        route.search.sort === column && route.search.dir === "asc"
          ? "desc"
          : "asc";
      return $.run(
        Router.patchSearch(AppRoute, route, { dir, sort: column }).pipe(
          Command.asNoop
        )
      );
    },
    UpdatedFilter: ($, { value }) =>
      $.run(
        Router.patchSearch(AppRoute, $.props.route, {
          filter: value === "" ? undefined : value,
        }).pipe(Command.asNoop)
      ),
  },
  view: (h, _model) => {
    const route = h.props.route._tag === "Machines" ? h.props.route : null;
    const filter = route?.search.filter ?? "";
    const sort: SortColumn = route?.search.sort ?? "name";
    const dir = route?.search.dir ?? "asc";
    return h.section
      .attrs({ "aria-label": "Machines" })
      .class("page")
      .children(
        PageHeader(h, {
          actions: h.input
            .attrs({
              "aria-label": "Filter machines by name",
              placeholder: "Filter machines",
              type: "search",
              value: filter,
            })
            .on("input", ({ value }) =>
              MachinesMessage.UpdatedFilter({ value })
            ),
          title: "Machines",
        }),
        AsyncResult.match(h.queries.machines, {
          onFailure: () =>
            h.p
              .attr("role", "alert")
              .children(
                "The cluster is unreachable — showing nothing until it answers."
              ),
          onInitial: () =>
            h.p.attr("role", "status").children("Connecting to the cluster…"),
          onSuccess: ({ value }) =>
            listBodyFragment(h, value, { dir, filter, sort }),
        })
      );
  },
});

const listBodyFragment = MachinesPageDef.fragment(
  (
    h,
    watch: MachinesWatch,
    view: {
      readonly dir: "asc" | "desc";
      readonly filter: string;
      readonly sort: SortColumn;
    }
  ) => {
    const usage = new Map(watch.usage.map((entry) => [entry.name, entry]));
    const rows = watch.machines
      .filter((machine) => machine.name.includes(view.filter))
      .toSorted(machineOrder(view.sort, view.dir, usage));
    return h.div.class("page-body").children(
      Freshness(h, watch),
      // The usage section degrades as one, never per-machine guesses.
      watch.usageUnavailable
        ? h.p
            .attr("role", "note")
            .class("muted")
            .children(
              "Metrics unavailable — usage columns are blank until VictoriaMetrics answers."
            )
        : null,
      rows.length === 0
        ? h.p
            .attr("role", "status")
            .children(
              view.filter === "" ? "No machines." : "No machines match."
            )
        : DataTable(h, {
            caption: "Machines in this cluster",
            columns: [
              { key: "name", label: "Machine" },
              { key: "status", label: "Status" },
              { key: "roles", label: "Roles" },
              { key: "ip", label: "Address" },
              { key: "cpu", label: "CPU" },
              { key: "memory", label: "Memory" },
              { key: "disk", label: "Disk" },
              { key: "age", label: "Age" },
            ],
            empty: "No machines match.",
            onSortColumn: (key) => MachinesMessage.PressedSort({ column: key }),
            row: (
              rowH,
              {
                row: machine,
              }: { readonly index: number; readonly row: Machine }
            ) =>
              rowH.tr.key(machine.name).children(
                rowH.td.children(
                  rowH.a
                    .attr(
                      "href",
                      AppRoute.Machine.href({
                        params: { name: machine.name },
                      })
                    )
                    .class("machine-link")
                    .children(machine.name)
                ),
                rowH.td.children(
                  rowH.span
                    .attrs({ "data-status": statusData(machine) })
                    .class("status")
                    .children(
                      rowH.span
                        .class("status-dot")
                        .attrs({ "aria-hidden": "true" }),
                      statusOf(machine)
                    )
                ),
                rowH.td.children(machine.roles.join(", ") || "—"),
                rowH.td.children(Data(rowH, machine.internalIp ?? "—")),
                rowH.td.children(
                  UsageCell(
                    rowH,
                    machine,
                    usage,
                    (entry) => `${entry.cpuPercent.toFixed(0)}%`
                  )
                ),
                rowH.td.children(
                  UsageCell(
                    rowH,
                    machine,
                    usage,
                    (entry) => `${entry.memoryPercent.toFixed(0)}%`
                  )
                ),
                rowH.td.children(
                  UsageCell(
                    rowH,
                    machine,
                    usage,
                    (entry) => `${entry.diskPercent.toFixed(0)}%`
                  )
                ),
                rowH.td.children(
                  rowH.span
                    .class("data")
                    .attrs({ title: machine.created })
                    .children(ageOf(machine.created, watch.lastUpdatedAt))
                )
              ),
            rowKey: (machine) => machine.name,
            rows,
            sort: { column: view.sort, dir: view.dir },
          }),
      h.p
        .class("muted")
        .children(
          `${gib(
            watch.machines.reduce(
              (total, machine) => total + machine.memoryBytes,
              0
            )
          )} of memory across ${watch.machines.length} machines`
        )
    );
  }
);

// The page owns its query layers; the entry owns only the transport.
export const MachinesPageLive = MachinesPage.pipe(
  Component.provide(MachineQueries)
);
