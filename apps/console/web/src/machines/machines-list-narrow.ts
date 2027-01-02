import type { MachinesWatch } from "@homelab/api/machines";
import { DataTableNarrow } from "@homelab/design/DataTable/Narrow";
import { ResultSummary } from "@homelab/design/ResultSummary";
import { Status } from "@homelab/design/Status";
import type { Machine } from "@homelab/domain/machine";
import type { MachineFleetHost } from "@homelab/domain/machine-fleet";

import { AppRoute } from "../registry/routes.ts";
import { fleetRoleSummary, listFacts, storageOf } from "./fleet-evidence.ts";
import {
  MachinesMessage,
  MachinesPageDef,
  PAGE_SIZES,
  ageOf,
  lastChangeOf,
  pageCountOf,
  pageSizeValueOf,
  statusDataOf,
  statusOf,
} from "./machines-page-def.ts";
import { percentOf, UsageCell } from "./machines-usage.ts";

export const MachinesNarrowList = MachinesPageDef.fragment(
  (
    h,
    props: {
      readonly watch: MachinesWatch;
      readonly usage: ReadonlyMap<string, MachinesWatch["usage"][number]>;
      readonly issues: ReadonlyMap<
        string,
        MachinesWatch["usageIssues"][number]
      >;
      readonly offline: (name: string) => string;
      readonly rows: readonly Machine[];
      readonly inventory: ReadonlyMap<string, MachineFleetHost> | undefined;
      readonly currentPage: number;
      readonly pageSize: number;
      readonly filter: string;
    }
  ) => {
    const {
      watch,
      usage,
      issues,
      rows,
      inventory,
      offline,
      currentPage,
      pageSize,
      filter,
    } = props;
    const pageCount = pageCountOf(rows.length, pageSize);
    const rangeEnd =
      currentPage * pageSize < rows.length
        ? currentPage * pageSize
        : rows.length;
    return h.div.class("machines-narrow").children(
      h.h2.class("sr-only").children("Machine list"),
      DataTableNarrow(h, {
        caption: "Machines in this cluster",
        cardValue: (machine: Machine, key) => {
          if (key === "cpu" || key === "memory" || key === "disk") {
            return UsageCell(h, machine, usage, issues, key);
          }
          return key === "status"
            ? Status(h, statusDataOf(machine), statusOf(machine))
            : undefined;
        },
        columns: [
          {
            cell: (machine: Machine) => machine.name,
            key: "name",
            label: "Machine",
            priority: 1,
          },
          {
            cell: (machine: Machine) => statusOf(machine),
            key: "status",
            label: "Status",
            priority: 2,
          },
          {
            cell: (machine: Machine) => fleetRoleSummary(machine, inventory),
            key: "roles",
            label: "Role",
            priority: 3,
          },
          {
            cell: (machine: Machine) => offline(machine.name),
            key: "offline",
            label: "If offline",
            priority: 4,
          },
          ...(["cpu", "memory", "disk"] as const).map((field, index) => ({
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
            label: {
              cpu: "CPU",
              disk: "Fullest volume",
              memory: "Memory",
            }[field],
            priority: 5 + index,
          })),
        ],
        empty: filter === "" ? "No machines." : "No machines match.",
        mode: "cards",
        rowDisclosure: (machine) => {
          const host = inventory?.get(machine.name);
          const facts = listFacts(host);
          return [
            ...[
              ["Last seen", facts.seen],
              ["Drain", facts.drain],
              ["Availability", facts.availability],
              ["Model eligibility", facts.model],
              ["CPU (Allocatable / Requested)", facts.cpu],
              ["Memory (Allocatable / Requested)", facts.memory],
              ["GPU", facts.gpu],
            ].flatMap(([label = "", value]) =>
              value === undefined ? [] : [{ label, value }]
            ),
            ...(host === undefined
              ? []
              : storageOf(host).filter(
                  ({ value }) => value !== "Not measured"
                )),
            { label: "Address", value: machine.internalIp ?? "Unavailable" },
            {
              label: "Age",
              value: ageOf(machine.created, watch.lastUpdatedAt),
            },
            {
              label: "Last change",
              value: lastChangeOf(machine, watch.lastUpdatedAt),
            },
            {
              label: "CPU capacity",
              value:
                machine.cpuCores > 0
                  ? `${machine.cpuCores} cores`
                  : "Unavailable",
            },
            {
              label: "Memory capacity",
              value:
                machine.memoryBytes > 0
                  ? `${(machine.memoryBytes / 1_073_741_824).toFixed(1)} GiB`
                  : "Unavailable",
            },
          ];
        },
        rowHref: (machine: Machine) =>
          AppRoute.Machine.href({ params: { name: machine.name } }),
        rowKey: (machine: Machine) => machine.name,
        rows: rows.slice((currentPage - 1) * pageSize, currentPage * pageSize),
      }),
      h.div
        .attrs({ "aria-label": "Machine pages", role: "group" })
        .class("machines-pagination")
        .children(
          h.label.class("machines-page-size").children(
            h.span.children("Rows per page"),
            h.select
              .attrs({ "aria-label": "Rows per page" })
              .value(String(pageSize))
              .on("change", ({ value }) => {
                const pageSizeValue = pageSizeValueOf(value);
                return pageSizeValue === undefined
                  ? undefined
                  : MachinesMessage.ChangePageSize({ value: pageSizeValue });
              })
              .children(
                ...PAGE_SIZES.map((size) =>
                  h.option.attrs({ value: String(size) }).children(String(size))
                )
              )
          ),
          h.button
            .class("button", "button-secondary", "button-sm")
            .attrs({
              "aria-label": "Previous page",
              disabled: currentPage <= 1 ? "" : undefined,
              type: "button",
            })
            .on("click", MachinesMessage.ChangePage({ page: currentPage - 1 }))
            .children("Previous"),
          h.span
            .attrs({ "aria-live": "polite" })
            .children(`Page ${currentPage} of ${pageCount}`),
          h.button
            .class("button", "button-secondary", "button-sm")
            .attrs({
              "aria-label": "Next page",
              disabled: currentPage >= pageCount ? "" : undefined,
              type: "button",
            })
            .on("click", MachinesMessage.ChangePage({ page: currentPage + 1 }))
            .children("Next")
        ),
      ResultSummary(h, {
        end: rangeEnd,
        itemLabel: "machines",
        start: (currentPage - 1) * pageSize + 1,
        total: rows.length,
      })
    );
  }
);
