import type { MachinesWatch } from "@homelab/api/machines";
import { DataTable } from "@homelab/design/DataTable";
import { Status } from "@homelab/design/Status";
import type { Machine } from "@homelab/domain/machine";
import type { MachineFleetHost } from "@homelab/domain/machine-fleet";

import { AppRoute } from "../registry/routes.ts";
import {
  availabilityOf,
  drainingOf,
  fleetRoleSummary,
  gpuOf,
  headroomOf,
  lastSeenOf,
  modelEligibilityOf,
} from "./fleet-evidence.ts";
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
      readonly inventory: ReadonlyMap<string, MachineFleetHost> | undefined;
      readonly sort: SortColumn;
      readonly dir: "asc" | "desc";
    }
  ) => {
    const { usage, issues, rows, sort, dir, inventory } = props;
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
          const host = inventory?.get(machine.name);
          const headroom = headroomOf(host);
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
              rowH.span
                .class("fleet-secondary")
                .children(`Seen: ${lastSeenOf(host)}`),
              rowH.span
                .class("fleet-secondary")
                .children(`Drain: ${drainingOf(host)}`)
            ),
            rowH.td.children(UsageCell(rowH, machine, usage, issues, "cpu")),
            rowH.td.children(UsageCell(rowH, machine, usage, issues, "memory")),
            rowH.td.children(UsageCell(rowH, machine, usage, issues, "disk")),
            rowH.td.children(
              fleetRoleSummary(host, inventory !== undefined),
              rowH.span
                .class("fleet-secondary")
                .children(
                  `Availability: ${availabilityOf(host)} · Model: ${modelEligibilityOf(host)}`
                ),
              rowH.span
                .class("fleet-secondary")
                .children("Allocatable / Requested"),
              rowH.span
                .class("fleet-secondary")
                .children(`CPU: ${headroom.cpu}`),
              rowH.span
                .class("fleet-secondary")
                .children(`Memory: ${headroom.memory}`),
              rowH.span
                .class("fleet-secondary")
                .children(
                  `GPU: ${gpuOf(host).installed} · VRAM ${gpuOf(host).vram}`
                )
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
