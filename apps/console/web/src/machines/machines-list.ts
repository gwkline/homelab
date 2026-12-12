// The machines list's body (SP-29): the summary strip, the states
// layer, and the table with meters — extracted so the page's own file
// stays the component and its update, and the reference slice's body
// reads as one piece. Every contract is the landed vocabulary's.
import type { MachinesWatch } from "@homelab/api/machines";
import { DataTable } from "@homelab/design/DataTable";
import { DataTableNarrow } from "@homelab/design/DataTable/Narrow";
import { TableStates } from "@homelab/design/DataTable/States";
import type { Machine } from "@homelab/domain/machine";

import type { Reading } from "../data/reading.ts";
import { AppRoute } from "../registry/routes.ts";
import type { SortColumn } from "./machines-page-def.ts";
import {
  MachinesMessage,
  MachinesPageDef,
  ageOf,
  machineOrder,
  statusDataOf,
  statusOf,
  tableStateOf,
} from "./machines-page-def.ts";
import { MachinesSummary } from "./machines-summary.ts";
import { percentOf, UsageCell } from "./machines-usage.ts";

export { clusterUsage } from "./machines-summary.ts";

export const listBodyFragment = MachinesPageDef.fragment(
  (
    h,
    watch: MachinesWatch,
    reading: Reading<MachinesWatch>,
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
      MachinesSummary(h, watch, usage, issues),
      // The source's story, in the states layer's words: a skeleton
      // while connecting, a sentence when refused, a banner when the
      // data ages — and nothing at all when the page is live.
      TableStates(h, {
        loading: { columns: 4, label: "Loading machines" },
        state: tableStateOf(reading),
      }),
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
        : h.div.class("machines-results").children(
            h.div.class("machines-narrow").children(
              h.div
                .class("machines-sort")
                .attr("aria-label", "Sort machines")
                .children(
                  ...(
                    [
                      "name",
                      "status",
                      "roles",
                      "ip",
                      "cpu",
                      "memory",
                      "disk",
                      "age",
                    ] as const
                  ).map((column) =>
                    h.button
                      .attrs({
                        "aria-label": `Sort by ${column}`,
                        "aria-pressed": view.sort === column ? "true" : "false",
                        type: "button",
                      })
                      .class("th-sort")
                      .on("click", MachinesMessage.PressedSort({ column }))
                      .children(
                        {
                          age: "Age",
                          cpu: "CPU",
                          disk: "Disk",
                          ip: "Address",
                          memory: "Memory",
                          name: "Machine",
                          roles: "Roles",
                          status: "Status",
                        }[column],
                        view.sort === column
                          ? h.span
                              .class("sort-arrow")
                              .attrs({ "aria-hidden": "true" })
                              .children(view.dir === "asc" ? "↑" : "↓")
                          : null
                      )
                  )
                ),
              DataTableNarrow(h, {
                caption: "Machines in this cluster",
                columns: [
                  {
                    cell: (machine: Machine) => machine.name,
                    key: "name",
                    label: "Machine",
                    priority: 1,
                  },
                  {
                    cell: statusOf,
                    key: "status",
                    label: "Status",
                    priority: 2,
                  },
                  {
                    cell: (machine: Machine) => machine.roles.join(", ") || "—",
                    key: "roles",
                    label: "Roles",
                    priority: 3,
                  },
                  {
                    cell: (machine: Machine) => machine.internalIp ?? "—",
                    key: "ip",
                    label: "Address",
                    priority: 4,
                  },
                  ...(["cpu", "memory", "disk"] as const).map(
                    (field, index) => ({
                      cell: (machine: Machine) => {
                        const issue = issues.get(`${machine.name}:${field}`);
                        const value = percentOf(usage.get(machine.name), field);
                        if (issue !== undefined) {
                          return `⚠ ${issue.value.toFixed(0)}% (invalid)`;
                        }
                        return value === undefined
                          ? "Unavailable"
                          : `${Math.round(value)}%`;
                      },
                      key: field,
                      label: field.toUpperCase(),
                      priority: 5 + index,
                    })
                  ),
                  {
                    cell: (machine: Machine) =>
                      ageOf(machine.created, watch.lastUpdatedAt),
                    key: "age",
                    label: "Age",
                    priority: 8,
                  },
                ],
                empty: "No machines match.",
                mode: "cards",
                rowHref: (machine: Machine) =>
                  AppRoute.Machine.href({ params: { name: machine.name } }),
                rowKey: (machine: Machine) => machine.name,
                rows,
              })
            ),
            h.div.class("machines-wide").children(
              DataTable(h, {
                caption: "Machines in this cluster",
                columns: [
                  { key: "name", label: "Machine" },
                  { key: "status", label: "Status" },
                  { key: "roles", label: "Roles" },
                  { align: "end", key: "ip", label: "Address" },
                  { align: "end", key: "cpu", label: "CPU" },
                  { align: "end", key: "memory", label: "Memory" },
                  { align: "end", key: "disk", label: "Disk" },
                  { key: "age", label: "Age" },
                ],
                empty: "No machines match.",
                onRowActivate: (machine: Machine) =>
                  MachinesMessage.PressedRow({ name: machine.name }),
                onSortColumn: (key) =>
                  MachinesMessage.PressedSort({ column: key }),
                // The row-link contract's page half, in full types: the
                // anchor stays the keyboard path, the click rides the row.
                row: (rowH, { activate, row: machine }) => {
                  const base = rowH.tr
                    .key(machine.name)
                    .attrs(
                      activate === undefined ? {} : { "data-activate": "" }
                    );
                  const wired =
                    activate === undefined ? base : base.on("click", activate);
                  return wired.children(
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
                        .attrs({ "data-status": statusDataOf(machine) })
                        .class("status")
                        .children(
                          rowH.span
                            .class("status-dot")
                            .attrs({ "aria-hidden": "true" }),
                          statusOf(machine)
                        )
                    ),
                    rowH.td.children(machine.roles.join(", ") || "—"),
                    rowH.td.children(machine.internalIp ?? "—"),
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
                  );
                },
                rowKey: (machine) => machine.name,
                rows,
                sort: { column: view.sort, dir: view.dir },
              })
            )
          )
    );
  }
);
