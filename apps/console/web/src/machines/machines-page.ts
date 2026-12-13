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
  },
  view: (h, model) => {
    const route = h.props.route._tag === "Machines" ? h.props.route : null;
    const filter = route?.search.filter ?? "";
    const capacity =
      route?._tag === "Machines" ? route.search.capacity : undefined;
    const sort: SortColumn = route?.search.sort ?? "name";
    const dir = route?.search.dir ?? "asc";
    const reading = readStream(h.queries.machines);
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
          : listBodyFragment(h, reading.data, reading, {
              capacity,
              cardPage: model.cardPage,
              dir,
              filter,
              sort,
            })
      );
  },
});

// The page owns its query layers; the entry owns only the transport.
export const MachinesPageLive = MachinesPage.pipe(
  Component.provide(MachineQueries)
);
