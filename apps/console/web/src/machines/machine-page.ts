import { Freshness } from "@homelab/design/Freshness";
import { PageHeader } from "@homelab/design/PageHeader";
import type { Machine } from "@homelab/domain/machine";
import { AsyncResult } from "effect/reactivity";
import { Component } from "effect/ui";

import { AppRoute } from "../registry/routes.ts";
import { ConnectionFailure } from "./connection-failure.ts";
import { Facts, Conditions, Load } from "./machine-detail.ts";
import { MachineFleetDetails } from "./machine-fleet-details.ts";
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
  const parts = [statusOf(machine)];
  if (!machine.ready) {
    parts.push("The cluster can’t confirm this machine can run apps.");
  }
  if (machine.cordoned) {
    parts.push(
      "Existing apps can keep running. Most new instances go elsewhere."
    );
  }
  return parts.join(" · ");
};
const MachinePage = MachinePageDef.make({
  init: () => ({ attentionOnly: false, hover: null, offlinePreview: false }),
  update: {
    FilterInstances: ($, { attentionOnly }) => $.evolve({ attentionOnly }),
    HoveredChart: ($, { at, chart }) =>
      $.evolve({ hover: at === null ? null : { at, chart } }),
    PickedRange: ($, { range }) => $.evolve({ hover: null, range }),
    PressedSort: ($, { column }) => ({
      ...$.model,
      podDir:
        $.model.podSort === column && $.model.podDir === "asc" ? "desc" : "asc",
      podSort: column,
    }),
    ToggledOfflinePreview: ($) =>
      $.evolve({ offlinePreview: !$.model.offlinePreview }),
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
            ConnectionFailure(
              h,
              "The cluster is unreachable.",
              AppRoute.Machine.href({ params: { name: h.props.machine } })
            ),
          onInitial: () => h.p.attr("role", "status").children("Connecting…"),
          onSuccess: ({ value }) => {
            const status =
              value.status === "live" && h.queries.machines.waiting
                ? "reconnecting"
                : value.status;
            const machine = machineOrNull(value, h.props.machine);
            if (machine === null) {
              return h.p
                .attr("role", "alert")
                .children(
                  `"${h.props.machine}" is not one of this cluster's machines.`
                );
            }
            return [
              status === "live"
                ? null
                : Freshness(h, {
                    staleAfter: Number.MAX_SAFE_INTEGER,
                    status: sourceOf(status),
                  }),
              h.p.class("machine-health").children(healthText(machine)),
              MachineFleetDetails(
                h,
                machine,
                { ...value, status },
                model.offlinePreview
              ),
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
                  Conditions(h, machine),
                  Facts(h, machine, value.lastUpdatedAt)
                ),
              Pods(
                h,
                model.attentionOnly,
                model.podSort
                  ? {
                      column: model.podSort,
                      dir: model.podDir ?? "asc",
                    }
                  : undefined
              ),
            ];
          },
        })
      ),
});

// The page owns its query layers; the entry owns only the transport.
export const MachinePageLive = MachinePage.pipe(
  Component.provide(MachineQueries)
);
