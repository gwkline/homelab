// The machines list: whole-envelope state from the fold, sortable by any
// column click, filterable by the search box, every view choice in the
// URL, virtualised so any cluster size scrolls smoothly, and honest
// about degraded modes — a reconnecting watch says so, a metrics outage
// blanks the usage columns rather than guessing zeroes.
import type {
  MachineUsage,
  MachineUsageIssue,
  MachinesWatch,
} from "@homelab/api/machines";
import { DataTable } from "@homelab/design/DataTable";
import { PageHeader } from "@homelab/design/Page";
import { Data } from "@homelab/design/Text";
import type { Machine } from "@homelab/domain/machine";
import { Command, Component, Router } from "effect/ui";
import type { Html } from "effect/ui/html";

import { readStream } from "../data/reading.ts";
import { StaleBanner } from "../data/stale-banner.ts";
import { AppRoute } from "../registry/routes.ts";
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

// Each reading is looked up alone: presence is per reading, so a node
// without a disk claim still shows its CPU and memory.
const percentOf = (
  entry: MachineUsage | undefined,
  field: "cpu" | "memory" | "disk"
): number | undefined => {
  if (entry === undefined) {
    return undefined;
  }
  if (field === "cpu") {
    return entry.cpuPercent;
  }
  if (field === "memory") {
    return entry.memoryPercent;
  }
  return entry.diskPercent;
};

// A usage cell: the reading, em-dash when this reading did not answer,
// and the issue mark when the reading could not be true (over
// capacity). Absence is the state; a zero or a clamped number would be
// a lie with a number's shape.
const UsageCell = <M>(
  h: Html.H<M>,
  machine: Machine,
  usage: ReadonlyMap<string, MachineUsage>,
  issues: ReadonlyMap<string, MachineUsageIssue>,
  field: "cpu" | "memory" | "disk"
) => {
  const issue = issues.get(`${machine.name}:${field}`);
  if (issue !== undefined) {
    return h.span
      .attrs({
        "data-status": "danger",
        title: `${issue.value.toFixed(0)}% of ${issue.field} capacity — the query or the node's capacity is wrong`,
      })
      .class("usage-issue")
      .children(`⚠ ${issue.value.toFixed(0)}%`);
  }
  const percent = percentOf(usage.get(machine.name), field);
  return percent === undefined ? "—" : Data(h, `${percent.toFixed(0)}%`);
};

const MachinesPage = MachinesPageDef.make({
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
        (() => {
          // The shared reading: last-known data survives a transport
          // failure, the banner says why the page is stale, and the
          // fold's own status rides inside the data.
          const reading = readStream(h.queries.machines);
          return [
            reading.data === null
              ? null
              : listBodyFragment(h, reading.data, { dir, filter, sort }),
            StaleBanner(h, reading, "machines"),
            reading.data === null && reading.state === "connecting"
              ? h.p
                  .attr("role", "status")
                  .children("Connecting to the cluster…")
              : null,
          ];
        })()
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
    const issues = new Map(
      watch.usageIssues.map((issue) => [`${issue.name}:${issue.field}`, issue])
    );
    const rows = watch.machines
      .filter((machine) => machine.name.includes(view.filter))
      .toSorted(machineOrder(view.sort, view.dir, usage));
    return h.div.class("page-body").children(
      // The connection story is told once, by the shell's status bar;
      // this page tells only its own: usage, and the rows.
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
                  UsageCell(rowH, machine, usage, issues, "cpu")
                ),
                rowH.td.children(
                  UsageCell(rowH, machine, usage, issues, "memory")
                ),
                rowH.td.children(
                  UsageCell(rowH, machine, usage, issues, "disk")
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
