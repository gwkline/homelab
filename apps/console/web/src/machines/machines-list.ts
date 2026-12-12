// The machines list's body (SP-29): the summary strip, the states
// layer, and the table with meters — extracted so the page's own file
// stays the component and its update, and the reference slice's body
// reads as one piece. Every contract is the landed vocabulary's.
import type {
  MachineUsage,
  MachineUsageIssue,
  MachinesWatch,
} from "@homelab/api/machines";
import { DataTable } from "@homelab/design/DataTable";
import { TableStates } from "@homelab/design/DataTable/States";
import { Meter } from "@homelab/design/Meter";
import type { Machine } from "@homelab/domain/machine";
import type { Html } from "effect/ui/html";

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

// The usage thresholds the whole console shares: comfortable below
// sixty percent, a warning band to eighty, danger past ninety-five.
// Fractions, because the Meter speaks fractions of capacity.
const USAGE_THRESHOLDS = [
  { at: 0.6, status: "ok" as const },
  { at: 0.8, status: "warn" as const },
  { at: 0.95, status: "danger" as const },
];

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

// A usage cell as the reference slice renders it: the Meter carries the
// fraction with the shared thresholds and its number, an over-capacity
// reading is the issue mark it became on the server — never a clamped
// number — and absence is the dash, not a zero.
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
  return Meter(h, {
    label: `${field} usage of ${machine.name}`,
    thresholds: USAGE_THRESHOLDS,
    value: percent === undefined ? undefined : percent / 100,
  });
};

// Weight only observed, valid readings by the capacity they describe.
export const clusterUsage = (
  machines: readonly Machine[],
  usage: ReadonlyMap<string, MachineUsage>,
  issues: ReadonlyMap<string, MachineUsageIssue>,
  field: "cpu" | "memory"
): { readonly value: number | undefined; readonly covered: number } => {
  let weighted = 0;
  let capacity = 0;
  let covered = 0;
  for (const machine of machines) {
    const size = field === "cpu" ? machine.cpuCores : machine.memoryBytes;
    const percent = percentOf(usage.get(machine.name), field);
    if (
      size <= 0 ||
      percent === undefined ||
      issues.has(`${machine.name}:${field}`)
    ) {
      continue;
    }
    weighted += percent * size;
    capacity += size;
    covered += 1;
  }
  return {
    covered,
    value: capacity > 0 ? weighted / capacity / 100 : undefined,
  };
};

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
    const ready = watch.machines.filter((machine) => machine.ready).length;
    const unready = watch.machines.filter((machine) => !machine.ready);
    const cpu = clusterUsage(watch.machines, usage, issues, "cpu");
    const memory = clusterUsage(watch.machines, usage, issues, "memory");
    return h.div.class("page-body").children(
      h.ul
        .class("machines-summary")
        .attr("aria-label", "Cluster summary")
        .children(
          h.li
            .class("machines-tile")
            .children(
              h.span.class("stat-tile-label").children("Machines"),
              h.strong
                .class("stat-tile-number")
                .children(`${watch.machines.length}`)
            ),
          h.li
            .class("machines-tile")
            .children(
              h.span.class("stat-tile-label").children("Ready"),
              h.strong
                .class("stat-tile-number")
                .children(`${ready} of ${watch.machines.length}`),
              h.span
                .class("machines-tile-detail")
                .children(
                  unready.length === 0
                    ? "All machines ready"
                    : `Not ready: ${unready.map((machine) => machine.name).join(", ")}`
                )
            ),
          ...(
            [
              ["Cluster CPU", cpu],
              ["Cluster memory", memory],
            ] as const
          ).map(([label, metric]) =>
            h.li
              .class("machines-tile")
              .key(label)
              .children(
                h.span.class("stat-tile-label").children(label),
                Meter(h, {
                  label,
                  thresholds: USAGE_THRESHOLDS,
                  value: metric.value,
                }),
                h.span
                  .class("machines-tile-detail")
                  .children(
                    `${metric.covered} of ${watch.machines.length} machines observed`
                  )
              )
          )
        ),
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
                      .on("click", MachinesMessage.PressedSort({ column }))
                      .children(
                        `${column}${view.sort === column ? { asc: " ↑", desc: " ↓" }[view.dir] : ""}`
                      )
                  )
                ),
              h.ul
                .class("data-table-cards")
                .attr("aria-label", "Machines in this cluster")
                .children(
                  ...rows.map((machine) =>
                    h.li
                      .key(machine.name)
                      .class("data-table-card")
                      .children(
                        h.h3.class("data-table-card-title").children(
                          h.a
                            .class("machine-link")
                            .attr(
                              "href",
                              AppRoute.Machine.href({
                                params: { name: machine.name },
                              })
                            )
                            .children(machine.name)
                        ),
                        h.dl.class("data-table-card-fields").children(
                          ...(
                            [
                              ["Status", statusOf(machine)],
                              ["Roles", machine.roles.join(", ") || "—"],
                              ["Address", machine.internalIp ?? "—"],
                              ...(["cpu", "memory", "disk"] as const).map(
                                (field) => {
                                  const issue = issues.get(
                                    `${machine.name}:${field}`
                                  );
                                  const value = percentOf(
                                    usage.get(machine.name),
                                    field
                                  );
                                  let text =
                                    value === undefined
                                      ? "Unavailable"
                                      : `${Math.round(value)}%`;
                                  if (issue !== undefined) {
                                    text = `⚠ ${issue.value.toFixed(0)}% (invalid)`;
                                  }
                                  return [field.toUpperCase(), text] as const;
                                }
                              ),
                              [
                                "Age",
                                ageOf(machine.created, watch.lastUpdatedAt),
                              ],
                            ] as const
                          ).map(([label, value]) =>
                            h.div
                              .class("data-table-card-field")
                              .children(
                                h.dt.children(label),
                                h.dd.children(value)
                              )
                          )
                        )
                      )
                  )
                )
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
