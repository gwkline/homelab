import type { Html } from "effect/ui/html";

import { AppRoute } from "../registry/routes.ts";
import type { NamespaceRow } from "./namespace-data.ts";
import { namespaceColumns } from "./namespace-data.ts";
import { ariaSortOf } from "./namespace-sort.ts";

export const NamespacesTable = <M>(
  h: Html.H<M>,
  visible: readonly NamespaceRow[],
  sort: (typeof namespaceColumns)[number],
  direction: number,
  onSort: (column: (typeof namespaceColumns)[number], direction: number) => M
) =>
  h.div.class("namespaces-table-wrap").children(
    h.table
      .attrs({ "aria-label": "Kubernetes namespace inventory" })
      .class("data-table")
      .children(
        h.thead.children(
          h.tr.children(
            ...namespaceColumns.map((column) =>
              h.th
                .attrs({
                  "aria-sort": ariaSortOf(sort === column, direction),
                  scope: "col",
                })
                .children(
                  h.button
                    .attrs({ type: "button" })
                    .on("click", () =>
                      onSort(column, sort === column && direction > 0 ? -1 : 1)
                    )
                    .children(column)
                )
            )
          )
        ),
        h.tbody.children(
          ...visible.map((row) =>
            h.tr.key(row.name).children(
              h.th.attrs({ scope: "row" }).children(
                h.a
                  .attrs({
                    href: AppRoute.Namespace.href({
                      params: { namespace: row.name },
                    }),
                  })
                  .children(row.name)
              ),
              h.td.attrs({ "data-label": "Phase" }).children(row.phase),
              h.td.attrs({ "data-label": "Labels" }).children(
                Object.entries(row.labels)
                  .map(([key, value]) => `${key}=${value}`)
                  .join(", ") || "None"
              ),
              h.td
                .attrs({ "data-label": "Pods" })
                .children(row.pods === null ? "Unavailable" : String(row.pods)),
              h.td
                .attrs({ "data-label": "Services" })
                .children(
                  row.services === null ? "Unavailable" : String(row.services)
                )
            )
          )
        )
      )
  );
