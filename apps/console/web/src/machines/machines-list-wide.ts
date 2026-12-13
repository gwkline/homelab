import type { MachinesWatch } from "@homelab/api/machines";
import { DataTable } from "@homelab/design/DataTable";
import type { Machine } from "@homelab/domain/machine";

import { AppRoute } from "../registry/routes.ts";
import type { SortColumn } from "./machines-page-def.ts";
import {
  MachinesMessage,
  MachinesPageDef,
  ageOf,
  lastChangeOf,
  streamLabelOf,
  statusDataOf,
  statusOf,
} from "./machines-page-def.ts";
import { UsageCell } from "./machines-usage.ts";

export const MachinesWideTable = MachinesPageDef.fragment(
  (
    h,
    props: {
      readonly watch: MachinesWatch;
      readonly usage: ReadonlyMap<string, MachinesWatch["usage"][number]>;
      readonly issues: ReadonlyMap<
        string,
        MachinesWatch["usageIssues"][number]
      >;
      readonly rows: readonly Machine[];
      readonly sort: SortColumn;
      readonly dir: "asc" | "desc";
      readonly transport:
        | "live"
        | "reconnecting"
        | "down"
        | "denied"
        | "connecting";
    }
  ) => {
    const { watch, usage, issues, rows, sort, dir, transport } = props;
    return h.div.class("machines-wide").children(
      DataTable(h, {
        caption: "Machines in this cluster",
        columns: [
          { key: "name", label: "Machine" },
          { key: "status", label: "Status" },
          { key: "roles", label: "Roles" },
          { align: "end", key: "ip", label: "Address" },
          { align: "end", key: "cpu", label: "CPU" },
          { align: "end", key: "memory", label: "Memory" },
          { align: "end", key: "disk", label: "PVC" },
          { key: "age", label: "Age" },
          { key: "change", label: "Last change" },
        ],
        empty: "No machines match.",
        onSortColumn: (key) => MachinesMessage.PressedSort({ column: key }),
        row: (rowH, { activate, row: machine }) => {
          const base = rowH.tr
            .key(machine.name)
            .attrs(activate === undefined ? {} : { "data-activate": "" });
          const wired =
            activate === undefined ? base : base.on("click", activate);
          return wired.children(
            rowH.td.children(
              rowH.a
                .attr(
                  "href",
                  AppRoute.Machine.href({ params: { name: machine.name } })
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
                  `${statusOf(machine)} · stream ${streamLabelOf(watch, transport)}`
                )
            ),
            rowH.td.children(
              rowH.div.class("machine-capacity-popover-wrap").children(
                machine.roles.join(", ") || "—",
                rowH.button
                  .attrs({
                    popovertarget: `capacity-${machine.name}`,
                    type: "button",
                  })
                  .class("machine-capacity-trigger")
                  .children("Capacity"),
                rowH.div
                  .attrs({ id: `capacity-${machine.name}`, popover: "auto" })
                  .class("machine-capacity-popover")
                  .children(
                    rowH.strong.children(`${machine.name} capacity`),
                    rowH.p.children(
                      `CPU: ${machine.cpuCores > 0 ? `${machine.cpuCores} cores` : "Unavailable"}`
                    ),
                    rowH.p.children(
                      `Memory: ${machine.memoryBytes > 0 ? `${(machine.memoryBytes / 1_073_741_824).toFixed(1)} GiB` : "Unavailable"}`
                    )
                  )
              )
            ),
            rowH.td.children(machine.internalIp ?? "—"),
            rowH.td.children(UsageCell(rowH, machine, usage, issues, "cpu")),
            rowH.td.children(UsageCell(rowH, machine, usage, issues, "memory")),
            rowH.td.children(UsageCell(rowH, machine, usage, issues, "disk")),
            rowH.td.children(
              rowH.span
                .class("data")
                .attrs({ title: machine.created })
                .children(ageOf(machine.created, watch.lastUpdatedAt))
            ),
            rowH.td.children(lastChangeOf(machine, watch.lastUpdatedAt))
          );
        },
        rowKey: (machine) => machine.name,
        rows,
        sort: { column: sort, dir },
      })
    );
  }
);
