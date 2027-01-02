import type { MachinesWatch } from "@homelab/api/machines";
import { DataTable } from "@homelab/design/DataTable";
import { Status } from "@homelab/design/Status";
import type { Machine } from "@homelab/domain/machine";
import type { MachineFleetHost } from "@homelab/domain/machine-fleet";

import { AppRoute } from "../registry/routes.ts";
import { fleetRoleSummary, listFacts } from "./fleet-evidence.ts";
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
      readonly offline: (name: string) => string;
      readonly rows: readonly Machine[];
      readonly inventory: ReadonlyMap<string, MachineFleetHost> | undefined;
      readonly sort: SortColumn;
      readonly dir: "asc" | "desc";
    }
  ) => {
    const { usage, issues, rows, sort, dir, inventory, offline } = props;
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
          const facts = listFacts(inventory?.get(machine.name));
          const secondary = (label: string, value: string | undefined) =>
            value === undefined
              ? null
              : rowH.span
                  .class("fleet-secondary")
                  .children(`${label}: ${value}`);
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
              Status(rowH, statusDataOf(machine), statusOf(machine)),
              secondary("Seen", facts.seen),
              secondary("Drain", facts.drain),
              secondary("If offline", offline(machine.name))
            ),
            rowH.td.children(UsageCell(rowH, machine, usage, issues, "cpu")),
            rowH.td.children(UsageCell(rowH, machine, usage, issues, "memory")),
            rowH.td.children(UsageCell(rowH, machine, usage, issues, "disk")),
            rowH.td.children(
              fleetRoleSummary(machine, inventory),
              secondary("Availability", facts.availability),
              secondary("Model", facts.model),
              facts.cpu === undefined && facts.memory === undefined
                ? null
                : rowH.span
                    .class("fleet-secondary")
                    .children("Allocatable / Requested"),
              secondary("CPU", facts.cpu),
              secondary("Memory", facts.memory),
              secondary("GPU", facts.gpu)
            )
          );
        },
        rowKey: (machine) => machine.name,
        rows,
        sort: { column: sort, dir },
      })
    );
  }
);
