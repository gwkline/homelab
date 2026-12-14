// slop: existing Pod route model now carries bounded log controls with its list state
import type { PodsWatch } from "@homelab/api/machines";
import { CollectionToolbar } from "@homelab/design/CollectionToolbar";
import { PageHeader } from "@homelab/design/PageHeader";
import type { PodSummary } from "@homelab/domain/pod";
import { Command, Component, Router } from "effect/ui";

import { readStream } from "../data/reading.ts";
import { AppRoute } from "../registry/routes.ts";
import { PodDetailQueries } from "./pod-detail-queries.ts";
import { PodDetail } from "./pod-detail-view.ts";
import { PodDiagnostics } from "./pod-diagnostics-view.ts";
import { PodsPageDef } from "./pods-page-def.ts";
import { PodsResults } from "./pods-results.ts";
import { PodsQueries } from "./queries.ts";

import "./pods.css";

const Page = PodsPageDef;

const compare = (a: string | number, b: string | number) =>
  typeof a === "number" && typeof b === "number"
    ? a - b
    : String(a).localeCompare(String(b));

const sortValue = (
  column: "name" | "namespace" | "phase" | "readiness" | "restarts" | "node",
  pod: PodSummary
): string | number | null => {
  switch (column) {
    case "namespace": {
      return pod.namespace;
    }
    case "phase": {
      return pod.phase;
    }
    case "readiness": {
      return pod.readyContainers === null || pod.totalContainers === 0
        ? -1
        : pod.readyContainers / pod.totalContainers;
    }
    case "restarts": {
      return pod.restarts;
    }
    case "node": {
      return pod.nodeName ?? "";
    }
    default: {
      return pod.name;
    }
  }
};

const matchesPod = (
  pod: PodSummary,
  namespace: string | undefined,
  term: string
) =>
  (namespace === undefined || pod.namespace === namespace) &&
  (term === "" ||
    pod.name.toLocaleLowerCase().includes(term) ||
    (pod.nodeName ?? "").toLocaleLowerCase().includes(term));

const freshnessText = (status: PodsWatch["status"]): string => {
  if (status === "live") {
    return "Live";
  }
  if (status === "reconnecting") {
    return "Reconnecting · showing last observed pods";
  }
  return "Access denied · showing last observed pods";
};

const scopeLabel = (scope: string | undefined, count: number, total: number) =>
  `${scope === undefined ? "All observed namespaces" : `Namespace ${scope}`} · ${count} of ${total} pods`;

const Pods = Page.fragment((h, watch: PodsWatch, route: AppRoute) => {
  if (route._tag !== "Pods") {
    return h.p.attr("role", "status").children("Opening pod collection…");
  }
  const { search } = route;
  const scope = search.namespace;
  const term = (search.filter ?? "").trim().toLocaleLowerCase();
  const namespaces = [
    ...new Set(watch.pods.map((pod) => pod.namespace)),
  ].toSorted();
  const matching = watch.pods.filter((pod) => matchesPod(pod, scope, term));
  const sort = search.sort ?? "name";
  const dir = search.dir === "desc" ? -1 : 1;
  const sorted = matching.toSorted((a, b) => {
    const left = sortValue(sort, a);
    const right = sortValue(sort, b);
    let order = 0;
    if (left === null) {
      order = right === null ? 0 : 1;
    } else if (right === null) {
      order = -1;
    } else {
      order = dir * compare(left, right);
    }
    return (
      order || compare(`${a.namespace}/${a.name}`, `${b.namespace}/${b.name}`)
    );
  });
  const pageSize = 25;
  const pageCount = Math.ceil(sorted.length / pageSize);
  const requestedPage = Math.trunc(Number(search.page ?? "1"));
  const page = requestedPage > 0 ? requestedPage : 1;
  const rows = sorted.slice((page - 1) * pageSize, page * pageSize);
  return h.section.class("page pods-page").children(
    PageHeader(h, {
      breadcrumbs: [{ label: "Infrastructure" }, { label: "Pods" }],
      title: "Pods",
    }),
    h.p
      .class("pods-scope")
      .attrs({ "aria-live": "polite" })
      .children(scopeLabel(scope, matching.length, watch.pods.length)),
    CollectionToolbar(h, {
      active: [
        ...(search.filter
          ? [{ id: "search", label: "Search", value: search.filter }]
          : []),
        ...(scope
          ? [{ id: "namespace", label: "Namespace", value: scope }]
          : []),
      ],
      filters: h.div.class("pods-controls").children(
        h.label.children(
          h.span.children("Namespace"),
          h.select
            .attrs({ "aria-label": "Namespace" })
            .value(scope ?? "")
            .on("change", ({ value }) => ({
              _tag: "SearchChanged" as const,
              namespace: value || undefined,
            }))
            .children(
              h.option.attrs({ value: "" }).children("All observed namespaces"),
              ...(scope !== undefined && !namespaces.includes(scope)
                ? [h.option.attrs({ value: scope }).children(scope)]
                : []),
              ...namespaces.map((namespace) =>
                h.option.attrs({ value: namespace }).children(namespace)
              )
            )
        )
      ),
      id: "pods-filter",
      label: "Search pods",
      onClear: () => ({
        _tag: "SearchChanged" as const,
        filter: undefined,
        namespace: undefined,
      }),
      onRemove: (id) =>
        id === "search"
          ? { _tag: "SearchChanged" as const, filter: undefined }
          : { _tag: "SearchChanged" as const, namespace: undefined },
      onSearch: (value) => ({
        _tag: "SearchChanged" as const,
        filter: value || undefined,
      }),
      placeholder: "Name or node",
      search: search.filter ?? "",
    }),
    h.p
      .attrs({ role: "status" })
      .class("pods-freshness")
      .children(
        `${freshnessText(watch.status)} · last update ${watch.lastUpdatedAt ?? "unknown"}`
      ),
    PodsResults(h, {
      dir: search.dir ?? "asc",
      hasFilter: Boolean(term || scope),
      page,
      pageCount,
      rows,
      sort: search.sort ?? "name",
    })
  );
});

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
      const eventReading = readStream(h.queries.events);
      const reading = readStream(h.queries.pod);
      if (reading.data === null) {
        return h.section.class("page pod-detail").children(
          PageHeader(h, {
            breadcrumbs: [
              {
                href: AppRoute.Pods.href({ search: { namespace } }),
                label: `Pods · ${namespace}`,
              },
            ],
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
        namespace,
        name,
        eventReading,
        h.queries.logs,
        model,
        (change) => ({ _tag: "LogsChanged" as const, ...change })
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
          h.p
            .attrs({ role: "status" })
            .children("Waiting for the initial pod snapshot…")
        );
    }
    return Pods(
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
