// One machine's page (SP-29's detail half — the reference slice):
// crumbs that lead back to the list, the facts as the landed grid with
// a copyable address, the node's conditions with their own words, the
// load charts side by side on the axis system, and the pods table.
// Every panel degrades independently and says which state it is in —
// a metrics outage dims the charts but the facts still answer, an
// unknown machine says so instead of rendering an empty page.
import { Freshness } from "@homelab/design/Freshness";
import { PageHeader } from "@homelab/design/PageHeader";
import { AsyncResult } from "effect/reactivity";
import { Component } from "effect/ui";

import { AppRoute } from "../registry/routes.ts";
import { Facts, Conditions, Load } from "./machine-detail.ts";
import {
  MachineMessage,
  MachinePageDef,
  machineOrNull,
  sourceOf,
} from "./machine-page-def.ts";
import { Pods } from "./machine-pods.ts";
import { MachineQueries } from "./queries.ts";

const MachinePage = MachinePageDef.make({
  init: () => ({ hover: null }),
  update: {
    HoveredChart: ($, { at, chart }) =>
      $.evolve({ hover: at === null ? null : { at, chart } }),
    PickedRange: ($, { range }) => $.evolve({ range }),
    PressedSort: ($, { column }) => ({
      ...$.model,
      podDir:
        $.model.podSort === column && $.model.podDir === "asc" ? "desc" : "asc",
      podSort: column,
    }),
  },
  view: (h, model) =>
    h.section
      .attrs({ "aria-label": `Machine ${h.props.machine}` })
      .class("page", "machine-detail")
      .children(
        PageHeader(h, {
          // The crumb trail replaces the old back-link: the list is
          // one hop up, this page the trail's current end.
          breadcrumbs: [
            { href: AppRoute.Machines.href(), label: "Machines" },
            { label: h.props.machine },
          ],
          title: h.props.machine,
        }),
        // The machine record decides between the page and its
        // not-found state; the load query independently reports an
        // unknown machine through its typed error.
        AsyncResult.match(h.queries.machines, {
          onFailure: () =>
            h.p.attr("role", "alert").children("The cluster is unreachable."),
          onInitial: () => h.p.attr("role", "status").children("Connecting…"),
          onSuccess: ({ value }) => {
            const machine = machineOrNull(value, h.props.machine);
            if (machine === null) {
              return h.p
                .attr("role", "alert")
                .children(
                  `"${h.props.machine}" is not one of this cluster's machines.`
                );
            }
            return [
              value.status === "live"
                ? null
                : Freshness(h, {
                    staleAfter: Number.MAX_SAFE_INTEGER,
                    status: sourceOf(value.status),
                  }),
              h.div
                .class("page-body")
                .children(
                  Facts(h, machine, value.lastUpdatedAt),
                  Conditions(h, machine)
                ),
              Load(
                h,
                h.props.machine,
                model.range ?? "24h",
                model.hover,
                (chart, at) => MachineMessage.HoveredChart({ at, chart })
              ),
              Pods(h, {
                column: model.podSort ?? "name",
                dir: model.podDir ?? "asc",
              }),
            ];
          },
        })
      ),
});

// The page owns its query layers; the entry owns only the transport.
export const MachinePageLive = MachinePage.pipe(
  Component.provide(MachineQueries)
);
