import type { Machine } from "@homelab/domain/machine";
// The machines table: sortable by column click, filterable by the search
// box, every view choice in the URL, virtualised so any cluster size
// scrolls smoothly, and live — the stream replaces the whole collection.
import { Order, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { VirtualList } from "effect/ui/kit";

import { AppRoute } from "../routes.ts";
import { MachineQueries, WatchMachines } from "./queries.ts";

const SortColumn = Schema.Literals(["name", "status", "roles", "ip"]);
type SortColumn = "name" | "status" | "roles" | "ip";

const MachinesMessage = UiSchema.TaggedEnum({
  PressedSort: { column: SortColumn },
  UpdatedFilter: { value: Schema.String },
});

// The row headline: a cordoned ready node is still serving, a not-ready
// node is the alarm — colour never carries this alone, the word does.
const statusOf = (machine: Machine): string => {
  if (!machine.ready) {
    return "NotReady";
  }
  return machine.cordoned ? "Cordon" : "Ready";
};

const byColumn: Record<SortColumn, (machine: Machine) => string> = {
  ip: (machine) => machine.internalIp ?? "",
  name: (machine) => machine.name,
  roles: (machine) => machine.roles.join(","),
  status: (machine) => statusOf(machine),
};

const machineOrder = (
  column: SortColumn,
  dir: "asc" | "desc"
): ((left: Machine, right: Machine) => number) => {
  const asc = Order.mapInput(Order.String, byColumn[column]);
  return dir === "asc" ? asc : (left, right) => asc(right, left);
};

const gib = (machine: Machine): string =>
  `${(machine.memoryBytes / 1_073_741_824).toFixed(0)} GiB`;

export const MachinesPageDef = Html.component({
  message: MachinesMessage,
  model: Schema.Struct({}),
  name: "MachinesPage",
  props: Schema.Struct({ route: AppRoute }),
  queries: {
    machines: { args: () => ({}), query: WatchMachines },
  },
});

const Rows = MachinesPageDef.fragment(
  (
    h,
    rows: readonly Machine[],
    view: {
      readonly dir: "asc" | "desc";
      readonly filter: string;
      readonly sort: SortColumn;
    }
  ) =>
    VirtualList(h, {
      props: { count: rows.length, itemSize: 44, overscan: 4 },
      view: (virtualList) =>
        virtualList.viewport(h.div.class("table-viewport")).children(
          virtualList.table(h.table.class("machine-table")).children(
            h.thead.children(
              h.tr.children(
                ColumnHead(h, "name", "Machine", view),
                ColumnHead(h, "status", "Status", view),
                ColumnHead(h, "roles", "Roles", view),
                ColumnHead(h, "ip", "Address", view),
                h.th.children("Kubelet"),
                h.th.children("Kernel"),
                h.th.children("Cores"),
                h.th.children("Memory")
              )
            ),
            virtualList.list(h.tbody).children(
              virtualList.items.map((index) => {
                const machine = rows[index];
                if (machine === undefined) {
                  return h.tr;
                }
                return virtualList
                  .item({ element: h.tr.key(machine.name), index })
                  .children(
                    h.td.children(
                      h.a
                        .attr(
                          "href",
                          AppRoute.Machine.href({
                            params: { name: machine.name },
                          })
                        )
                        .class("machine-link")
                        .children(machine.name)
                    ),
                    h.td.children(
                      h.span
                        .attrs({
                          "data-status": statusOf(machine).toLowerCase(),
                        })
                        .class("machine-status")
                        .children(statusOf(machine))
                    ),
                    h.td.children(machine.roles.join(", ") || "—"),
                    h.td.children(
                      h.span.class("data").children(machine.internalIp ?? "—")
                    ),
                    h.td.children(
                      h.span.class("data").children(machine.kubeletVersion)
                    ),
                    h.td.children(
                      h.span.class("data").children(machine.kernelVersion)
                    ),
                    h.td.children(
                      h.span.class("data").children(String(machine.cpuCores))
                    ),
                    h.td.children(h.span.class("data").children(gib(machine)))
                  );
              })
            )
          )
        ),
    })
);

const ariaSortFor = (
  view: { readonly sort: SortColumn; readonly dir: "asc" | "desc" },
  column: SortColumn
): "ascending" | "descending" | "none" => {
  if (view.sort !== column) {
    return "none";
  }
  return view.dir === "asc" ? "ascending" : "descending";
};

const ColumnHead = MachinesPageDef.fragment(
  (
    h,
    column: SortColumn,
    label: string,
    view: { readonly sort: SortColumn; readonly dir: "asc" | "desc" }
  ) =>
    h.th.attrs({ "aria-sort": ariaSortFor(view, column) }).children(
      h.button
        .attrs({ "aria-label": `Sort by ${label}`, type: "button" })
        .class("th-sort")
        .on("click", MachinesMessage.PressedSort({ column }))
        .children(
          label,
          view.sort === column
            ? h.span
                .attrs({ "aria-hidden": "true" })
                .class("sort-arrow")
                .children(view.dir === "asc" ? "↑" : "↓")
            : null
        )
    )
);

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
        h.header.class("page-header").children(
          h.h1.class("page-title").children("Machines"),
          h.input
            .attrs({
              "aria-label": "Filter machines by name",
              placeholder: "Filter machines",
              type: "search",
              value: filter,
            })
            .on("input", ({ value }) =>
              MachinesMessage.UpdatedFilter({ value })
            )
        ),
        AsyncResult.match(h.queries.machines, {
          onFailure: () =>
            h.p
              .attr("role", "alert")
              .children(
                "The cluster is unreachable — showing nothing until it answers."
              ),
          onInitial: () =>
            h.p.attr("role", "status").children("Connecting to the cluster…"),
          onSuccess: ({ value, waiting }) => {
            const rows = value
              .filter((machine) => machine.name.includes(filter))
              .toSorted(machineOrder(sort, dir));
            return h.div.children(
              waiting
                ? h.p.attr("role", "status").children("Reconnecting…")
                : null,
              rows.length === 0
                ? h.p
                    .attr("role", "status")
                    .children(
                      filter === "" ? "No machines." : "No machines match."
                    )
                : Rows(h, rows, { dir, filter, sort })
            );
          },
        })
      );
  },
});

// The page owns its query layers; the entry owns only the transport.
export const MachinesPageLive = MachinesPage.pipe(
  Component.provide(MachineQueries)
);
