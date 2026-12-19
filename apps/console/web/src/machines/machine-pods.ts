import type { WatchStatus } from "@homelab/api/machines";
import { DataTable } from "@homelab/design/DataTable";
import { Freshness } from "@homelab/design/Freshness";
import { Status } from "@homelab/design/Status";
import { Data } from "@homelab/design/Text";
import type { PodSummary } from "@homelab/domain/pod";
import { AsyncResult } from "effect/reactivity";
import type { Html } from "effect/ui/html";

import { AppRoute } from "../registry/routes.ts";
import type { PodSort } from "./machine-page-def.ts";
import {
  MachineMessage,
  MachinePageDef,
  podOrder,
  sourceOf,
} from "./machine-page-def.ts";

const phaseKind = (phase: string) => {
  switch (phase) {
    case "Running": {
      return "ok";
    }
    case "Pending": {
      return "warn";
    }
    case "Failed": {
      return "danger";
    }
    case "Succeeded": {
      return "neutral";
    }
    default: {
      return "unknown";
    }
  }
};

const freshnessWord = <M>(h: Html.H<M>, status: WatchStatus) =>
  Freshness(h, {
    staleAfter: Number.MAX_SAFE_INTEGER,
    status: sourceOf(status),
  });

export const Pods = MachinePageDef.fragment(
  (h, sort: { column: PodSort; dir: "asc" | "desc" } | undefined) =>
    AsyncResult.match(h.queries.pods, {
      onFailure: () => h.p.attr("role", "alert").children("Pods unavailable."),
      onInitial: () => h.p.attr("role", "status").children("Loading pods…"),
      onSuccess: ({ value }) =>
        h.section
          .attrs({ "aria-label": "Pods on this machine" })
          .class("panel")
          .children(
            h.div
              .class("panel-header")
              .children(h.h2.class("panel-title").children("Pods")),
            h.div.class("panel-body").children(
              // The page header already states the fold's status; this
              // line appears only when the PODS watch itself degrades.
              value.status === "live" ? null : freshnessWord(h, value.status),
              value.pods.length === 0
                ? h.p.attr("role", "status").children("Nothing scheduled here.")
                : h.div.class("machine-pod-groups").children(
                    ...[...new Set(value.pods.map((pod) => pod.namespace))]
                      .toSorted()
                      .map((namespace) => {
                        const pods = value.pods.filter(
                          (pod) => pod.namespace === namespace
                        );
                        return h.section
                          .key(namespace)
                          .attrs({
                            "aria-label": `Pods in namespace ${namespace}`,
                          })
                          .children(
                            h.h3.children(
                              h.a
                                .attrs({
                                  href: AppRoute.Pods.href({
                                    search: { namespace },
                                  }),
                                })
                                .children(namespace)
                            ),
                            DataTable(h, {
                              caption: `Pods in namespace ${namespace}`,
                              columns: [
                                { key: "name", label: "Pod" },
                                { key: "namespace", label: "Namespace" },
                                { key: "phase", label: "Phase" },
                                {
                                  align: "end",
                                  key: "restarts",
                                  label: "Restarts",
                                },
                              ],
                              empty: "Nothing scheduled here.",
                              onSortColumn: (key) =>
                                MachineMessage.PressedSort({ column: key }),
                              row: (rowH, { row: pod }: { row: PodSummary }) =>
                                rowH.tr
                                  .key(`${pod.namespace}/${pod.name}`)
                                  .children(
                                    rowH.td.children(
                                      rowH.a
                                        .attrs({
                                          href: AppRoute.Pod.href({
                                            params: {
                                              name: pod.name,
                                              namespace: pod.namespace,
                                            },
                                          }),
                                        })
                                        .children(pod.name)
                                    ),
                                    rowH.td.children(pod.namespace),
                                    rowH.td.children(
                                      Status(
                                        rowH,
                                        phaseKind(pod.phase),
                                        pod.phase
                                      ),
                                      ...(pod.waitingReason === null
                                        ? []
                                        : [
                                            rowH.span
                                              .class("status-summary-detail")
                                              .children(
                                                `Waiting: ${pod.waitingReason}`
                                              ),
                                          ])
                                    ),
                                    rowH.td.children(
                                      pod.restarts === null
                                        ? "Unavailable"
                                        : Data(rowH, pod.restarts)
                                    )
                                  ),
                              rowKey: (pod) => `${pod.namespace}/${pod.name}`,
                              rows: [...pods].toSorted(
                                sort === undefined
                                  ? undefined
                                  : podOrder(sort.column, sort.dir)
                              ),
                            })
                          );
                      })
                  )
            )
          ),
    })
);
