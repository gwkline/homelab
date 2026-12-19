import { Freshness } from "@homelab/design/Freshness";
import { PageHeader } from "@homelab/design/PageHeader";
import type { Machine } from "@homelab/domain/machine";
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
import { statusOf } from "./machines-page-def.ts";
import { MachineQueries } from "./queries.ts";

const healthText = (machine: Machine) => {
  const reason = machine.conditions?.find(
    (condition) => condition.type === "Ready"
  )?.reason;
  const parts = [statusOf(machine)];
  if (!machine.ready) {
    parts.push(
      reason || "The cluster can’t confirm this machine can run pods."
    );
  }
  if (machine.cordoned) {
    parts.push("Existing pods can keep running. Most new pods go elsewhere.");
  }
  return parts.join(" · ");
};
const MachinePage = MachinePageDef.make({
  init: () => ({ hover: null }),
  update: {
    HoveredChart: ($, { at, chart }) =>
      $.evolve({ hover: at === null ? null : { at, chart } }),
    PickedRange: ($, { range }) => $.evolve({ hover: null, range }),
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
              h.p.class("machine-health").children(healthText(machine)),
              Load(
                h,
                h.props.machine,
                model.range ?? "24h",
                model.hover,
                (chart, at) => MachineMessage.HoveredChart({ at, chart })
              ),
              h.div
                .class("page-body")
                .children(
                  Facts(h, machine, value.lastUpdatedAt),
                  Conditions(h, machine)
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
