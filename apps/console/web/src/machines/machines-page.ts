// The machines list — the reference slice every page task copies (SP-29):
// the whole landed vocabulary composed at final quality. The header
// carries the freshness word and the search field; the summary strip
// reads the cluster through the fold's own trend; the table carries
// meters in the usage columns, numeric alignment, row links whose
// affordance this page wires; and the states layer tells the source's
// story — loading is a skeleton, a refused source is a sentence, stale
// keeps the last good rows on screen under its banner. Every view
// choice (sort, filter) stays in the URL; no render reads the clock —
// ages and staleness ride the data's own timestamps.

import { Freshness } from "@homelab/design/Freshness";
import { PageHeader } from "@homelab/design/PageHeader";
import { SearchField } from "@homelab/design/TextField";
import { Command, Component, Router } from "effect/ui";

import { readStream } from "../data/reading.ts";
import { AppRoute } from "../registry/routes.ts";
import { listBodyFragment } from "./machines-list.ts";
import type { SortColumn } from "./machines-page-def.ts";
import {
  MachinesMessage,
  MachinesPageDef,
  freshnessOf,
} from "./machines-page-def.ts";
import { MachineQueries } from "./queries.ts";

const MachinesPage = MachinesPageDef.make({
  init: () => ({}),
  update: {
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
  view: (h, _model) => {
    const route = h.props.route._tag === "Machines" ? h.props.route : null;
    const filter = route?.search.filter ?? "";
    const sort: SortColumn = route?.search.sort ?? "name";
    const dir = route?.search.dir ?? "asc";
    const reading = readStream(h.queries.machines);
    return h.section
      .attrs({ "aria-label": "Machines" })
      .class("page")
      .children(
        PageHeader(h, {
          actions: SearchField(h, {
            id: "machines-filter",
            label: "Filter machines",
            onClear: () => MachinesMessage.UpdatedFilter({ value: "" }),
            onUpdate: (value) => MachinesMessage.UpdatedFilter({ value }),
            value: filter,
          }),
          status:
            reading.data === null
              ? null
              : Freshness(h, {
                  // Without an age the word is the whole story — the
                  // page never reads the clock to derive one.
                  staleAfter: Number.MAX_SAFE_INTEGER,
                  status: freshnessOf(reading),
                }),
          title: "Machines",
        }),
        reading.data === null
          ? h.p.attr("role", "status").children("Connecting to the cluster…")
          : listBodyFragment(h, reading.data, reading, { dir, filter, sort })
      );
  },
});

// The page owns its query layers; the entry owns only the transport.
export const MachinesPageLive = MachinesPage.pipe(
  Component.provide(MachineQueries)
);
