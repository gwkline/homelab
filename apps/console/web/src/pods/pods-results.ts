import type { PodSummary } from "@homelab/domain/pod";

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
    return [
      h.div.class("pods-table-wrap").children(
        h.table.attrs({ "aria-label": "Pods" }).children(
          h.thead.children(
            h.tr.children(
              ...columns.map((column) =>
                h.th.attrs({ scope: "col" }).children(
                  h.button
                    .attrs({
                      "aria-label": `Sort by ${column}`,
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
                      `${column.at(0)?.toUpperCase() ?? ""}${column.slice(1)}`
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
                      }),
                    })
                    .children(pod.name)
                ),
                h.td
                  .attrs({ "data-label": "Namespace" })
                  .children(pod.namespace),
                h.td
                  .attrs({ "data-label": "Phase" })
                  .children(
                    pod.phase,
                    pod.waitingReason === null
                      ? null
                      : h.span
                          .class("pods-waiting")
                          .children(` · ${pod.waitingReason}`)
                  ),
                h.td
                  .attrs({ "data-label": "Readiness" })
                  .children(readinessText(pod)),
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
