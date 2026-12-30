import type { WatchStatus } from "@homelab/api/machines";
import { DataTable } from "@homelab/design/DataTable";
import { DataTableNarrow } from "@homelab/design/DataTable/Narrow";
import { Freshness } from "@homelab/design/Freshness";
import { Status } from "@homelab/design/Status";
import { Data } from "@homelab/design/Text";
import type { PodSummary } from "@homelab/domain/pod";
import { AsyncResult } from "effect/reactivity";
import type { Html } from "effect/ui/html";

import { instanceStatus, needsAttention } from "../pods/instance-status.ts";
import { AppRoute } from "../registry/routes.ts";
import { ConnectionFailure } from "./connection-failure.ts";
import type { PodSort } from "./machine-page-def.ts";
import {
  MachineMessage,
  MachinePageDef,
  podOrder,
  sourceOf,
} from "./machine-page-def.ts";

const rowHref = ({ name, namespace }: PodSummary) =>
  AppRoute.Pod.href({ params: { name, namespace } });
const rowKey = (pod: PodSummary) => `${pod.namespace}/${pod.name}`;

const statusCell = <M>(h: Html.H<M>, pod: PodSummary) => {
  const { kind, label } = instanceStatus(pod);
  return Status(h, kind, label);
};
const emptyText = (live: boolean, attentionOnly: boolean) => {
  if (!live) {
    return "No matching instances in the last available data.";
  }
  return attentionOnly
    ? "No observed instances need attention."
    : "Nothing scheduled here.";
};

const attentionFirst = (a: PodSummary, b: PodSummary) =>
  Number(needsAttention(b)) - Number(needsAttention(a)) ||
  a.name.localeCompare(b.name);

const freshnessWord = <M>(h: Html.H<M>, status: WatchStatus) =>
  Freshness(h, {
    staleAfter: Number.MAX_SAFE_INTEGER,
    status: sourceOf(status),
  });

export const Pods = MachinePageDef.fragment(
  (
    h,
    attentionOnly: boolean,
    sort: { column: PodSort; dir: "asc" | "desc" } | undefined
  ) =>
    AsyncResult.match(h.queries.pods, {
      onFailure: () =>
        ConnectionFailure(
          h,
          "Instances unavailable.",
          AppRoute.Machine.href({ params: { name: h.props.machine } })
        ),
      onInitial: () =>
        h.p.attr("role", "status").children("Loading instances…"),
      onSuccess: ({ value }) => {
        const status =
          value.status === "live" && h.queries.pods.waiting
            ? "reconnecting"
            : value.status;
        const affected = value.pods.filter(needsAttention);
        const visible = attentionOnly ? affected : value.pods;
        return h.section
          .attrs({ "aria-label": "Pods on this machine" })
          .class("panel")
          .children(
            h.div.class("panel-header").children(
              h.h2.class("panel-title").children("Instances"),
              h.div
                .class("machine-instance-filter")
                .attrs({ "aria-label": "Filter instances", role: "group" })
                .children(
                  ...[false, true].map((only) =>
                    h.button
                      .class("button", "button-secondary", "button-sm")
                      .attrs({
                        "aria-pressed":
                          only === attentionOnly ? "true" : "false",
                        type: "button",
                      })
                      .on(
                        "click",
                        MachineMessage.FilterInstances({ attentionOnly: only })
                      )
                      .children(
                        only
                          ? `Needs attention · ${affected.length}`
                          : `All · ${value.pods.length}`
                      )
                  )
                )
            ),
            h.div.class("panel-body").children(
              // The page header already states the fold's status; this
              // line appears only when the PODS watch itself degrades.
              status === "live" ? null : freshnessWord(h, status),
              visible.length === 0
                ? h.p
                    .attr("role", "status")
                    .children(emptyText(status === "live", attentionOnly))
                : h.div.class("machine-pod-groups").children(
                    ...[...new Set(visible.map((pod) => pod.namespace))]
                      .toSorted()
                      .map((namespace) => {
                        const pods = visible.filter(
                          (pod) => pod.namespace === namespace
                        );
                        const collection = {
                          caption: `Pods in namespace ${namespace}`,
                          empty: "Nothing scheduled here.",
                          rowKey,
                          rows: pods.toSorted(
                            sort
                              ? podOrder(sort.column, sort.dir)
                              : attentionFirst
                          ),
                        };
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
                            DataTableNarrow(h, {
                              ...collection,
                              cardValue: (pod, key) =>
                                key === "phase"
                                  ? statusCell(h, pod)
                                  : undefined,
                              columns: [
                                {
                                  cell: (pod: PodSummary) => pod.name,
                                  key: "name",
                                  label: "Instance",
                                  priority: 0,
                                },
                                {
                                  cell: (pod: PodSummary) =>
                                    instanceStatus(pod).label,
                                  key: "phase",
                                  label: "Status",
                                  priority: 1,
                                },
                                {
                                  cell: (pod: PodSummary) =>
                                    String(pod.restarts ?? "Unavailable"),
                                  key: "restarts",
                                  label: "Restarts",
                                  priority: 2,
                                },
                              ],
                              mode: "cards",
                              rowHref,
                            }),
                            DataTable(h, {
                              columns: [
                                { key: "name", label: "Instance" },
                                { key: "phase", label: "Status" },
                                {
                                  align: "end",
                                  key: "restarts",
                                  label: "Restarts",
                                },
                              ],
                              onSortColumn: (key) =>
                                MachineMessage.PressedSort({ column: key }),
                              row: (rowH, { row: pod }: { row: PodSummary }) =>
                                rowH.tr
                                  .key(`${pod.namespace}/${pod.name}`)
                                  .children(
                                    rowH.td.children(
                                      rowH.a
                                        .attrs({
                                          href: rowHref(pod),
                                        })
                                        .children(pod.name)
                                    ),
                                    rowH.td.children(statusCell(rowH, pod)),
                                    rowH.td
                                      .class("num")
                                      .children(
                                        pod.restarts === null
                                          ? "Unavailable"
                                          : Data(rowH, pod.restarts)
                                      )
                                  ),
                              ...collection,
                              sort,
                            })
                          );
                      })
                  )
            )
          );
      },
    })
);
