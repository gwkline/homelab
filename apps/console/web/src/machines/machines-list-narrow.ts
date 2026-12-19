import type { MachinesWatch } from "@homelab/api/machines";
import { DataTableNarrow } from "@homelab/design/DataTable/Narrow";
import { ResultSummary } from "@homelab/design/ResultSummary";
import type { Machine } from "@homelab/domain/machine";

import { AppRoute } from "../registry/routes.ts";
import type { SortColumn } from "./machines-page-def.ts";
import {
  MachinesMessage,
  MachinesPageDef,
  PAGE_SIZES,
  ageOf,
  lastChangeOf,
  pageCountOf,
  pageSizeValueOf,
  streamLabelOf,
  statusOf,
} from "./machines-page-def.ts";
import { percentOf } from "./machines-usage.ts";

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
      readonly rows: readonly Machine[];
      readonly currentPage: number;
      readonly pageSize: number;
      readonly sort: SortColumn;
      readonly dir: "asc" | "desc";
      readonly filter: string;
      readonly transport:
        | "live"
        | "reconnecting"
        | "down"
        | "denied"
        | "connecting";
    }
  ) => {
    const {
      watch,
      usage,
      issues,
      rows,
      currentPage,
      pageSize,
      sort,
      dir,
      filter,
      transport,
    } = props;
    const pageCount = pageCountOf(rows.length, pageSize);
    const rangeEnd =
      currentPage * pageSize < rows.length
        ? currentPage * pageSize
        : rows.length;
    return h.div.class("machines-narrow").children(
      h.h2.class("sr-only").children("Machine list"),
      h.div
        .class("machines-sort")
        .attrs({ "aria-label": "Sort machines", role: "group" })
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
              "change",
            ] as const
          ).map((column) => {
            const labels = {
              age: "Age",
              change: "Last change",
              cpu: "CPU",
              disk: "PVC",
              ip: "Address",
              memory: "Memory",
              name: "Machine",
              roles: "Roles",
              status: "Status",
            } as const;
            return h.button
              .attrs({
                "aria-label": `Sort by ${labels[column]}`,
                "aria-pressed": sort === column ? "true" : "false",
                type: "button",
              })
              .class("th-sort")
              .on("click", MachinesMessage.PressedSort({ column }))
              .children(
                labels[column],
                sort === column
                  ? h.span
                      .class("sort-arrow")
                      .attrs({ "aria-hidden": "true" })
                      .children(dir === "asc" ? "↑" : "↓")
                  : null
              );
          })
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
            cell: (machine: Machine) =>
              `${statusOf(machine)} · stream ${streamLabelOf(watch, transport)}`,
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
            label: { cpu: "CPU", disk: "PVC utilization", memory: "Memory" }[
              field
            ],
            priority: 5 + index,
          })),
          {
            cell: (machine: Machine) =>
              ageOf(machine.created, watch.lastUpdatedAt),
            key: "age",
            label: "Age",
            priority: 8,
          },
          {
            cell: (machine: Machine) =>
              lastChangeOf(machine, watch.lastUpdatedAt),
            key: "change",
            label: "Last change",
            priority: 9,
          },
        ],
        empty: filter === "" ? "No machines." : "No machines match.",
        mode: "cards",
        rowDisclosure: (machine) => [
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
        ],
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
