import type { MachinesWatch } from "@homelab/api/machines";
import { DataTable } from "@homelab/design/DataTable";
import { Status } from "@homelab/design/Status";
import type { Machine } from "@homelab/domain/machine";

import { AppRoute } from "../registry/routes.ts";
import type { SortColumn } from "./machines-page-def.ts";
import {
  MachinesMessage,
  MachinesPageDef,
  statusDataOf,
  statusOf,
} from "./machines-page-def.ts";
import { UsageCell } from "./machines-usage.ts";

export const MachinesWideTable = MachinesPageDef.fragment(
  (
    h,
    props: {
      readonly usage: ReadonlyMap<string, MachinesWatch["usage"][number]>;
      readonly issues: ReadonlyMap<
        string,
        MachinesWatch["usageIssues"][number]
      >;
      readonly rows: readonly Machine[];
      readonly sort: SortColumn;
      readonly dir: "asc" | "desc";
    }
  ) => {
    const { usage, issues, rows, sort, dir } = props;
    return h.div.class("machines-wide").children(
      DataTable(h, {
        caption: "Machines in this cluster",
        columns: [
          { key: "name", label: "Machine" },
          { key: "status", label: "Status" },
          { align: "end", key: "cpu", label: "CPU" },
          { align: "end", key: "memory", label: "Memory" },
          { align: "end", key: "disk", label: "Fullest volume" },
          { key: "roles", label: "Role" },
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
              Status(rowH, statusDataOf(machine), statusOf(machine))
            ),
            rowH.td.children(UsageCell(rowH, machine, usage, issues, "cpu")),
            rowH.td.children(UsageCell(rowH, machine, usage, issues, "memory")),
            rowH.td.children(UsageCell(rowH, machine, usage, issues, "disk")),
            rowH.td.children(machine.roles.join(", ") || "—")
          );
        },
        rowKey: (machine) => machine.name,
        rows,
        sort: { column: sort, dir },
      })
    );
  }
);
