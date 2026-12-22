// slop: existing Pod route model now carries bounded log controls with its list state
import { PageHeader } from "@homelab/design/PageHeader";
import { Command, Component, Router } from "effect/ui";

import { readStream } from "../data/reading.ts";
import { AppRoute } from "../registry/routes.ts";
import { PodDetailQueries } from "./pod-detail-queries.ts";
import { PodDetail } from "./pod-detail-view.ts";
import { PodDiagnostics } from "./pod-diagnostics-view.ts";
import { PodsListView } from "./pods-list-view.ts";
import { PodsPageDef } from "./pods-page-def.ts";
import { PodsQueries } from "./queries.ts";

import "./pods.css";

const Page = PodsPageDef;

const podBreadcrumb = (route: Extract<AppRoute, { _tag: "Pod" }>) => {
  const { from, ...scope } = route.search;
  const back = from === "list" ? scope : { namespace: route.params.namespace };
  return {
    href: AppRoute.Pods.href({ search: back }),
    label: back.namespace ? `Pods · ${back.namespace}` : "Pods",
  };
};
const PodsPage = Page.make({
  init: () => ({
    logsContainer: null,
    logsFollow: true,
    logsOpen: false,
    logsPrevious: false,
    logsSearch: "",
    logsTailLines: 100 as const,
    version: 0,
  }),
  update: {
    LogsChanged: ($, next) => ({
      ...$.model,
      logsContainer:
        "container" in next ? (next.container ?? null) : $.model.logsContainer,
      logsFollow: next.follow ?? $.model.logsFollow,
      logsOpen: next.open ?? $.model.logsOpen,
      logsPrevious: next.previous ?? $.model.logsPrevious,
      logsSearch: next.search?.slice(0, 128) ?? $.model.logsSearch,
      logsTailLines: next.tailLines ?? $.model.logsTailLines,
    }),
    SearchChanged: ($, next) => {
      const { route } = $.props;
      if (route._tag !== "Pods") {
        return $.model;
      }
      const resetsPage =
        "filter" in next || "namespace" in next || "sort" in next;
      return $.run(
        Router.patchSearch(
          AppRoute,
          route,
          {
            ...route.search,
            ...next,
            page: resetsPage ? undefined : (next.page ?? route.search.page),
          },
          {
            history: "push",
          }
        ).pipe(Command.asNoop)
      );
    },
  },
  view: (h, model) => {
    if (h.props.route._tag === "Pod") {
      const { namespace, name } = h.props.route.params;
      const breadcrumb = podBreadcrumb(h.props.route);
      const eventReading = readStream(h.queries.events);
      const reading = readStream(h.queries.pod);
      if (reading.data === null) {
        return h.section.class("page pod-detail").children(
          PageHeader(h, {
            breadcrumbs: [breadcrumb, { label: name }],
            title: name,
          }),
          reading.state === "down"
            ? h.div
                .attrs({ role: "alert" })
                .children(
                  "Pod detail watch failed. Retry the live watch.",
                  h.a
                    .attrs({ href: globalThis.location.href })
                    .children(" Retry")
                )
            : h.p.attrs({ role: "status" }).children("Loading pod detail…"),
          PodDiagnostics(
            h,
            null,
            eventReading,
            namespace,
            name,
            h.queries.logs,
            model,
            (change) => ({ _tag: "LogsChanged" as const, ...change })
          )
        );
      }
      let detail = reading.data;
      if (reading.state === "down") {
        detail = {
          ...reading.data,
          availability: reading.data.pod === null ? "unavailable" : "found",
          status: "reconnecting",
        };
      }
      return PodDetail(
        h,
        detail,
        breadcrumb,
        namespace,
        name,
        eventReading,
        h.queries.logs,
        model,
        (change) => ({ _tag: "LogsChanged" as const, ...change }),
        h.children.actions()
      );
    }
    const reading = readStream(h.queries.pods);
    if (
      reading.data === null ||
      (reading.data.status === "permission-denied" &&
        reading.data.lastUpdatedAt === null)
    ) {
      const denied = reading.data?.status === "permission-denied";
      return h.section
        .class("page pods-page")
        .children(
          PageHeader(h, { title: "Pods" }),
          h.children.savedViews(),
          reading.state === "down" || denied
            ? h.div
                .attrs({ role: "alert" })
                .children(
                  h.p.children(
                    denied
                      ? "Pod access denied. Retry after access is restored."
                      : "Pod data is unavailable. Retry the live watch."
                  ),
                  h.a
                    .attrs({ href: globalThis.location.href })
                    .children("Retry")
                )
            : h.p.attrs({ role: "status" }).children("Loading pod data…")
        );
    }
    if (reading.data.lastUpdatedAt === null && reading.state !== "down") {
      return h.section
        .class("page pods-page")
        .children(
          PageHeader(h, { title: "Pods" }),
          h.children.savedViews(),
          h.p
            .attrs({ role: "status" })
            .children("Waiting for the initial pod snapshot…")
        );
    }
    return PodsListView(
      h,
      reading.state === "down"
        ? { ...reading.data, status: "reconnecting" as const }
        : reading.data,
      h.props.route._tag === "Pods" ? h.props.route : AppRoute.Pods({})
    );
  },
});

export const PodsPageLive = PodsPage.pipe(
  Component.provide([PodsQueries, PodDetailQueries])
);
