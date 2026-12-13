import type { PodsWatch } from "@homelab/api/machines";
import { PageHeader } from "@homelab/design/PageHeader";
import { Schema } from "effect";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { readStream } from "../data/reading.ts";
import { WatchPods } from "../pods/queries.ts";
import { AppRoute } from "../registry/routes.ts";
import {
  compareNamespaceRows,
  namespaceFreshness,
  namespaceColumns,
  namespaceGroupsOf,
} from "./namespace-data.ts";

import "./namespaces.css";

const Def = Html.component({
  message: UiSchema.TaggedEnum({
    Changed: {
      dir: Schema.optional(Schema.Literals(["asc", "desc"])),
      filter: Schema.optional(Schema.String),
      page: Schema.optional(Schema.String),
      sort: Schema.optional(
        Schema.Literals([
          "name",
          "pods",
          "ready",
          "pending",
          "failed",
          "restarts",
        ])
      ),
    },
  }),
  model: Schema.Struct({ version: Schema.Finite }),
  name: "NamespacesPage",
  props: Schema.Struct({ route: AppRoute }),
  queries: { pods: { args: () => ({}), query: WatchPods } },
});

const sortDirection = (sign: number) => (sign > 0 ? "ascending" : "descending");
const Page = Def.make({
  init: () => ({ version: 0 }),
  update: {
    Changed: ($, next) => {
      const { route } = $.props;
      if (route._tag !== "Namespaces") {
        return $.model;
      }
      const resets = "filter" in next || "sort" in next;
      return $.run(
        Router.patchSearch(
          AppRoute,
          route,
          {
            ...route.search,
            ...next,
            page: resets ? undefined : (next.page ?? route.search.page),
          },
          { history: "push" }
        ).pipe(Command.asNoop)
      );
    },
  },
  // oxlint-disable complexity -- route combines list, detail, and stream availability states.
  // slop: one shared pod watch drives list, scoped detail, and availability states.
  view: (h) => {
    const { route } = h.props;
    const reading = readStream(h.queries.pods);
    const detail = route._tag === "Namespace";
    const namespace = detail ? route.params.namespace : undefined;
    const title = namespace ?? "Namespaces";
    const header = PageHeader(h, {
      breadcrumbs: [
        { label: "Infrastructure" },
        ...(detail
          ? [{ href: AppRoute.Namespaces.href(), label: "Namespaces" }]
          : []),
      ],
      title,
    });
    const denied = reading.data?.status === "permission-denied";
    if (
      reading.data === null ||
      (denied && reading.data?.lastUpdatedAt === null)
    ) {
      let firstRead;
      if (reading.state === "down") {
        firstRead = h.div
          .attrs({ role: "alert" })
          .children(
            "Pod data is unavailable. Retry the existing pod watch.",
            h.a.attrs({ href: globalThis.location.href }).children(" Retry")
          );
      } else if (denied) {
        firstRead = h.div
          .attrs({ role: "alert" })
          .children(
            "Pod access denied. Retry after access is restored.",
            h.a.attrs({ href: globalThis.location.href }).children(" Retry")
          );
      } else {
        firstRead = h.p
          .attrs({ role: "status" })
          .children("Loading observed pods…");
      }
      return h.section.class("page").children(header, firstRead);
    }
    const watch: PodsWatch =
      reading.state === "down"
        ? { ...reading.data, status: "reconnecting" }
        : reading.data;
    if (watch.lastUpdatedAt === null) {
      return h.section
        .class("page")
        .children(
          header,
          h.p
            .attrs({ role: "status" })
            .children("Waiting for the initial pod snapshot…")
        );
    }
    const groups = namespaceGroupsOf(watch.pods);
    const found = namespace === undefined ? undefined : groups.get(namespace);
    const filter =
      route._tag === "Namespaces"
        ? (route.search.filter ?? "").trim().toLowerCase()
        : "";
    const list = [...groups]
      .filter(([name]) => name.toLowerCase().includes(filter))
      .map(([name, counts]) => ({ name, ...counts }));
    const search = route._tag === "Namespaces" ? route.search : undefined;
    const sort = search?.sort ?? "name";
    const sign = search?.dir === "desc" ? -1 : 1;
    list.sort((a, b) => compareNamespaceRows(a, b, sort, sign));
    const requestedPage = Number(search?.page ?? "1");
    const page =
      Number.isInteger(requestedPage) && requestedPage > 0 ? requestedPage : 1;
    const pageCount = Math.ceil(list.length / 25);
    const pageSize = 25;
    const rows = list.slice((page - 1) * pageSize, page * pageSize);
    const freshness = namespaceFreshness(watch.status);
    let body;
    if (detail && found === undefined) {
      body = h.p
        .attrs({ role: "status" })
        .children(`No pods are currently observed in namespace ${namespace}.`);
    } else if (detail && found !== undefined) {
      body = h.div.children(
        h.p.children(
          `${found.ready}/${found.pods} observed pods fully ready · ${found.readyUnknown} readiness unknown · ${found.pending} pending · ${found.failed} failed · ${found.restarts === null ? `${found.restartTotalsUnknown} pod restart totals unavailable` : `${found.restarts} restarts`}`
        ),
        h.a
          .attrs({ href: AppRoute.Pods.href({ search: { namespace } }) })
          .children(`Browse pods in ${namespace}`)
      );
    } else {
      body = h.div.children(
        h.label.children(
          h.span.children("Search namespaces"),
          h.input
            .attrs({
              placeholder: "Namespace name",
              type: "search",
              value: search?.filter ?? "",
            })
            .on("input", ({ value }) => ({
              _tag: "Changed" as const,
              filter: value || undefined,
            }))
        ),
        list.length === 0
          ? h.p
              .attrs({ role: "status" })
              .children(
                filter.length > 0
                  ? "No observed namespaces match this search."
                  : "No pods are currently observed, so no namespaces can be listed."
              )
          : h.div.class("namespaces-table-wrap").children(
              h.table
                .attrs({ "aria-label": "Namespaces observed through pods" })
                .children(
                  h.thead.children(
                    h.tr.children(
                      ...namespaceColumns.map((column) =>
                        h.th
                          .attrs({
                            "aria-sort":
                              sort === column ? sortDirection(sign) : "none",
                            scope: "col",
                          })
                          .children(
                            h.button
                              .attrs({ type: "button" })
                              .on("click", () => ({
                                _tag: "Changed" as const,
                                dir:
                                  sort === column && sign > 0
                                    ? ("desc" as const)
                                    : ("asc" as const),
                                sort: column,
                              }))
                              .children(`${column[0] ?? ""}${column.slice(1)}`)
                          )
                      )
                    )
                  ),
                  h.tbody.children(
                    ...rows.map((row) =>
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
                        ...namespaceColumns
                          .slice(1)
                          .map((column) =>
                            h.td
                              .attrs({ "data-label": column })
                              .children(
                                row[column] === null
                                  ? "Unavailable"
                                  : String(row[column])
                              )
                          )
                      )
                    )
                  )
                )
            ),
        pageCount > 1
          ? h.div
              .attrs({ "aria-label": "Namespace pages", role: "group" })
              .children(
                h.button
                  .attrs({
                    disabled: page <= 1 ? "" : undefined,
                    type: "button",
                  })
                  .on("click", () => ({
                    _tag: "Changed" as const,
                    page: String(page - 1),
                  }))
                  .children("Previous"),
                h.span
                  .attrs({ "aria-live": "polite" })
                  .children(`Page ${page} of ${pageCount}`),
                h.button
                  .attrs({
                    disabled: page >= pageCount ? "" : undefined,
                    type: "button",
                  })
                  .on("click", () => ({
                    _tag: "Changed" as const,
                    page: String(page + 1),
                  }))
                  .children("Next")
              )
          : null
      );
    }
    return h.section
      .class("page namespaces-page")
      .children(
        header,
        h.p
          .attrs({ role: "note" })
          .children(
            "Namespaces observed through the current pod stream. Namespaces with no observed pods are not listed; this is not a complete namespace inventory."
          ),
        h.p
          .attrs({ "aria-live": "polite", role: "status" })
          .children(
            `${freshness} · ${groups.size} namespaces observed through ${watch.pods.length} pods`
          ),
        body
      );
  },
  // oxlint-enable complexity
});
export const NamespacesPageLive = Page.pipe(Component.provide(WatchPods.layer));
