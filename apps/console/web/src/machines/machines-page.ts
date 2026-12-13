// The list keeps its sort and filter in the route and reads freshness from the shared shell.

import { PageHeader } from "@homelab/design/PageHeader";
import { SearchField } from "@homelab/design/TextField";
import { Command, Component, Router } from "effect/ui";

import { readStream } from "../data/reading.ts";
import { AppRoute } from "../registry/routes.ts";
import { listBodyFragment } from "./machines-list.ts";
import type { SortColumn } from "./machines-page-def.ts";
import { MachinesMessage, MachinesPageDef } from "./machines-page-def.ts";

import "./machines-list.css";

import { MachineQueries } from "./queries.ts";

const MachinesPage = MachinesPageDef.make({
  init: () => ({ cardPage: 0 }),
  update: {
    ChangeCardPage: ($, { page }) => $.evolve({ cardPage: page }),
    PressedRow: ($, { name }) =>
      $.run(
        Router.push(AppRoute, AppRoute.Machine({ params: { name } })).pipe(
          Command.asNoop
        )
      ),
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
    UpdatedReadiness: ($, { value }) =>
      $.run(
        Router.patchSearch(AppRoute, $.props.route, {
          readiness: value === "" ? undefined : value,
        }).pipe(Command.asNoop)
      ),
    UpdatedRole: ($, { value }) =>
      $.run(
        Router.patchSearch(AppRoute, $.props.route, {
          role: value === "" ? undefined : value,
        }).pipe(Command.asNoop)
      ),
    UpdatedUnhealthy: ($, { value }) =>
      $.run(
        Router.patchSearch(AppRoute, $.props.route, {
          unhealthy: value ? "true" : undefined,
        }).pipe(Command.asNoop)
      ),
  },
  view: (h, model) => {
    const route = h.props.route._tag === "Machines" ? h.props.route : null;
    const filter = route?.search.filter ?? "";
    const capacity =
      route?._tag === "Machines" ? route.search.capacity : undefined;
    const sort: SortColumn = route?.search.sort ?? "name";
    const dir = route?.search.dir ?? "asc";
    const reading = readStream(h.queries.machines);
    const roles = [
      ...new Set(
        (reading.data?.machines ?? []).flatMap((machine) => machine.roles)
      ),
    ].toSorted();
    return h.section
      .attrs({ "aria-label": "Machines" })
      .class("page", "machines-page")
      .children(
        PageHeader(h, {
          actions: SearchField(h, {
            hideLabel: true,
            id: "machines-filter",
            label: "Filter machines",
            onClear: () => MachinesMessage.UpdatedFilter({ value: "" }),
            onUpdate: (value) => MachinesMessage.UpdatedFilter({ value }),
            placeholder: "Filter machines…",
            value: filter,
          }),
          title:
            capacity === undefined
              ? "Machines"
              : `Machines · ${capacity.toUpperCase()} readings`,
        }),
        reading.data === null
          ? h.p.attr("role", "status").children("Connecting to the cluster…")
          : [
              h.div
                .attrs({ "aria-label": "Machine filters", role: "group" })
                .class("machine-filters")
                .children(
                  ...(
                    [
                      ["", "All readiness"],
                      ["ready", "Ready"],
                      ["not-ready", "Not ready"],
                    ] as const
                  ).map(([value, label]) =>
                    h.button
                      .attrs({
                        "aria-pressed":
                          (route?.search.readiness ?? "") === value
                            ? "true"
                            : "false",
                        type: "button",
                      })
                      .on("click", MachinesMessage.UpdatedReadiness({ value }))
                      .children(label)
                  ),
                  ...roles.map((role) =>
                    h.button
                      .attrs({
                        "aria-pressed":
                          (route?.search.role ?? "") === role
                            ? "true"
                            : "false",
                        type: "button",
                      })
                      .on(
                        "click",
                        MachinesMessage.UpdatedRole({
                          value:
                            (route?.search.role ?? "") === role ? "" : role,
                        })
                      )
                      .children(role)
                  ),
                  h.button
                    .attrs({
                      "aria-pressed":
                        route?.search.unhealthy === "true" ? "true" : "false",
                      type: "button",
                    })
                    .on(
                      "click",
                      MachinesMessage.UpdatedUnhealthy({
                        value: route?.search.unhealthy !== "true",
                      })
                    )
                    .children("Unhealthy only")
                ),
              listBodyFragment(h, reading.data, reading, {
                capacity,
                cardPage: model.cardPage,
                dir,
                filter,
                readiness: route?.search.readiness,
                role: route?.search.role,
                sort,
                unhealthy: route?.search.unhealthy === "true",
              }),
            ]
      );
  },
});

// The page owns its query layers; the entry owns only the transport.
export const MachinesPageLive = MachinesPage.pipe(
  Component.provide(MachineQueries)
);
