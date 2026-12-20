import type { PodSummary } from "@homelab/domain/pod";
import type { Html } from "effect/ui/html";

import { issueKindsOf, reasonLabels, reasonOf } from "../issues/issues-data.ts";
import { AppRoute } from "../registry/routes.ts";
import { PodsPageDef } from "./pods-page-def.ts";

const columns = [
  "name",
  "namespace",
  "phase",
  "readiness",
  "restarts",
  "node",
] as const;
type Column = (typeof columns)[number];

export const podState = (pod: PodSummary) => {
  const kinds = issueKindsOf(pod);
  if (kinds.includes("unhealthy") || kinds.includes("unscheduled")) {
    return reasonLabels[reasonOf({ kinds, pod })];
  }
  if (pod.waitingReason) {
    return pod.waitingReason;
  }
  if (pod.phase === "Running" && kinds.includes("unready")) {
    return reasonLabels.readiness;
  }
  return pod.phase === "Pending" ? "Waiting to start" : pod.phase;
};

const readinessText = (pod: PodSummary): string => {
  if (pod.phase === "Succeeded") {
    return "Completed";
  }
  if (pod.phase === "Failed") {
    return "Failed";
  }
  if (pod.readyContainers === null || pod.totalContainers === 0) {
    return "Unavailable";
  }
  return `${pod.readyContainers}/${pod.totalContainers} ready`;
};

const readinessBar = <M>(h: Html.H<M>, pod: PodSummary) => {
  if (
    pod.readyContainers === null ||
    pod.totalContainers === 0 ||
    pod.phase === "Succeeded" ||
    pod.phase === "Failed"
  ) {
    return null;
  }
  return h.span
    .class("pod-ready-track")
    .attrs({ "aria-hidden": "true" })
    .children(
      h.span.style({
        width: `${(pod.readyContainers / pod.totalContainers) * 100}%`,
      })
    );
};

const MobileSort = PodsPageDef.fragment(
  (h, options: { readonly dir: "asc" | "desc"; readonly sort: Column }) =>
    h.div.class("pods-mobile-sort").children(
      h.select
        .attrs({ "aria-label": "Sort pods" })
        .value(options.sort)
        .on("change", ({ value }) => ({
          _tag: "SearchChanged" as const,
          sort: columns.find((column) => column === value),
        }))
        .children(
          ...columns.map((column) =>
            h.option
              .attrs({ value: column })
              .children(`Sort by ${column === "phase" ? "status" : column}`)
          )
        ),
      h.button
        .class("button", "button-ghost", "button-sm")
        .attrs({
          "aria-label":
            options.dir === "asc" ? "Sort descending" : "Sort ascending",
          type: "button",
        })
        .on("click", {
          _tag: "SearchChanged",
          dir: options.dir === "asc" ? "desc" : "asc",
          sort: options.sort,
        })
        .children(options.dir === "asc" ? "↑" : "↓")
    )
);

export const PodsResults = PodsPageDef.fragment(
  (
    h,
    options: {
      readonly rows: readonly PodSummary[];
      readonly page: number;
      readonly pageCount: number;
      readonly sort: Column;
      readonly dir: "asc" | "desc";
      readonly hasFilter: boolean;
    }
  ) => {
    if (options.rows.length === 0) {
      return h.p
        .class("pods-empty")
        .attrs({ role: "status" })
        .children(
          options.hasFilter
            ? "No pods match the current search and scope."
            : "No pods are currently observed."
        );
    }
    const { route } = h.props;
    const direction = options.dir === "asc" ? "ascending" : "descending";
    return [
      MobileSort(h, options),
      h.div.class("pods-table-wrap").children(
        // ui-table: Pod rows pair a readiness graphic with linkable identity and a separate phone view.
        h.table.attrs({ "aria-label": "Pods" }).children(
          h.thead.children(
            h.tr.children(
              ...columns.map((column) =>
                h.th
                  .attrs({
                    "aria-sort": options.sort === column ? direction : "none",
                    scope: "col",
                  })
                  .children(
                    h.button
                      .class("button", "button-ghost", "button-sm")
                      .attrs({
                        "aria-label": `Sort by ${column === "phase" ? "status" : column}`,
                        type: "button",
                      })
                      .on("click", () => ({
                        _tag: "SearchChanged" as const,
                        dir:
                          options.sort === column && options.dir !== "desc"
                            ? ("desc" as const)
                            : ("asc" as const),
                        sort: column,
                      }))
                      .children(
                        column === "phase"
                          ? "Status"
                          : `${column.at(0)?.toUpperCase() ?? ""}${column.slice(1)}`
                      )
                  )
              )
            )
          ),
          h.tbody.children(
            ...options.rows.map((pod) =>
              h.tr.key(`${pod.namespace}/${pod.name}`).children(
                h.th.attrs({ scope: "row" }).children(
                  h.a
                    .attrs({
                      href: AppRoute.Pod.href({
                        params: { name: pod.name, namespace: pod.namespace },
                        search:
                          route._tag === "Pods"
                            ? { ...route.search, from: "list" }
                            : {},
                      }),
                    })
                    .children(pod.name)
                ),
                h.td
                  .attrs({ "data-label": "Namespace" })
                  .children(pod.namespace),
                h.td
                  .attrs({ "data-label": "Status" })
                  .children(
                    h.span
                      .class(issueKindsOf(pod).length > 0 ? "pods-waiting" : "")
                      .children(podState(pod))
                  ),
                h.td
                  .attrs({ "data-label": "Readiness" })
                  .children(
                    h.div
                      .class("pod-readiness")
                      .children(readinessText(pod), readinessBar(h, pod))
                  ),
                h.td
                  .attrs({ "data-label": "Restarts" })
                  .children(
                    pod.restarts === null ? "Unavailable" : String(pod.restarts)
                  ),
                h.td.attrs({ "data-label": "Node" }).children(
                  pod.nodeName === null
                    ? h.span.class("pods-unscheduled").children("Unscheduled")
                    : h.a
                        .attrs({
                          href: AppRoute.Machine.href({
                            params: { name: pod.nodeName },
                          }),
                        })
                        .children(pod.nodeName)
                )
              )
            )
          )
        )
      ),
      options.pageCount > 1
        ? h.div
            .attrs({ "aria-label": "Pod pages", role: "group" })
            .class("pods-pagination")
            .children(
              h.button
                .class("button", "button-ghost", "button-sm")
                .attrs({
                  disabled: options.page <= 1 ? "" : undefined,
                  type: "button",
                })
                .on("click", () => ({
                  _tag: "SearchChanged" as const,
                  page: String(options.page - 1),
                }))
                .children("Previous"),
              h.span
                .attrs({ "aria-live": "polite" })
                .children(`Page ${options.page} of ${options.pageCount}`),
              h.button
                .class("button", "button-ghost", "button-sm")
                .attrs({
                  disabled: options.page >= options.pageCount ? "" : undefined,
                  type: "button",
                })
                .on("click", () => ({
                  _tag: "SearchChanged" as const,
                  page: String(options.page + 1),
                }))
                .children("Next")
            )
        : null,
    ];
  }
);
