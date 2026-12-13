import type { EventsWatch } from "@homelab/api/events";
import { Layer } from "effect";
import { Component, Command, Router } from "effect/ui";
import type { Html } from "effect/ui/html";

import { readStream } from "../data/reading.ts";
import { AppRoute } from "../registry/routes.ts";
import { EventsClientLive } from "./events-client.ts";
import { EventsPageDef } from "./events-page-def.ts";
import { WatchEvents } from "./queries.ts";

import "./events.css";

const Page = EventsPageDef;
const title = <M>(h: Html.H<M>) =>
  h.header
    .class("pageheader")
    .children(
      h.div
        .class("pageheader-main")
        .children(h.h1.class("page-title").children("Kubernetes Events"))
    );
const statusText = (watch: EventsWatch) => {
  if (watch.status === "live") {
    return "Live Events stream";
  }
  if (watch.status === "reconnecting") {
    return "Reconnecting · showing last observed Events";
  }
  return "Event access denied · showing last observed Events";
};
const routeFilter = (route: AppRoute) =>
  route._tag === "Events" ? route.search : {};
const eventsFor = (
  watch: EventsWatch,
  search: ReturnType<typeof routeFilter>
) =>
  watch.events.filter(
    (event) =>
      (search.type === undefined || event.type === search.type) &&
      (search.namespace === undefined ||
        event.namespace === search.namespace) &&
      (search.objectNamespace === undefined ||
        event.involvedNamespace === search.objectNamespace) &&
      (search.involved === undefined ||
        `${event.involvedKind}/${event.involvedName}`
          .toLocaleLowerCase()
          .includes(search.involved.toLocaleLowerCase())) &&
      (search.filter === undefined ||
        `${event.reason} ${event.involvedKind} ${event.involvedName} ${event.involvedNamespace ?? ""}`
          .toLocaleLowerCase()
          .includes(search.filter.toLocaleLowerCase()))
  );
const eventCard = <M>(h: Html.H<M>, event: EventsWatch["events"][number]) => {
  const namespace = event.involvedNamespace;
  let objectHref: string | undefined;
  if (event.involvedKind.toLocaleLowerCase() === "pod" && namespace !== null) {
    objectHref = AppRoute.Pod.href({
      params: { name: event.involvedName, namespace },
    });
  } else if (
    event.involvedKind.toLocaleLowerCase() === "node" &&
    namespace === null
  ) {
    objectHref = AppRoute.Machine.href({
      params: { name: event.involvedName },
    });
  }
  const objectName = `${event.involvedKind}/${event.involvedName}`;
  const eventsHref = AppRoute.Events.href({
    search: {
      involved: objectName,
      ...(namespace === null ? {} : { objectNamespace: namespace }),
    },
  });
  return h.article
    .key(event.uid)
    .class("events-card")
    .children(
      h.div
        .class("events-heading")
        .children(
          h.span
            .class(`events-type events-type-${event.type.toLocaleLowerCase()}`)
            .children(event.type),
          h.h2.children(event.reason),
          h.span
            .class("events-count")
            .children(
              event.count === null ? "Count not reported" : `×${event.count}`
            )
        ),
      h.p
        .class("events-object")
        .children(
          "Involved object: ",
          objectHref
            ? h.a.attrs({ href: objectHref }).children(objectName)
            : objectName,
          namespace === null ? " (cluster-scoped)" : ` · ${namespace}`
        ),
      h.p
        .class("events-namespace")
        .children(`Event namespace: ${event.namespace}`),
      h.dl.children(
        h.dt.children("First observed"),
        h.dd.children(event.firstObservedAt ?? "Unavailable"),
        h.dt.children("Last observed"),
        h.dd.children(event.lastObservedAt ?? "Unavailable")
      ),
      h.a
        .class("events-related")
        .attrs({ href: eventsHref })
        .children("Show Events for this object"),
      namespace !== null && event.involvedKind.toLocaleLowerCase() === "pod"
        ? h.a
            .class("events-related")
            .attrs({
              href: AppRoute.Issues.href({
                search: { filter: event.involvedName, namespace },
              }),
            })
            .children("Show Pod issues")
        : null
    );
};
const Events = Page.fragment((h, watch: EventsWatch, route: AppRoute) => {
  const search = routeFilter(route);
  const namespaces = [
    ...new Set(watch.events.map((event) => event.namespace)),
  ].toSorted();
  const events = eventsFor(watch, search);
  const controls = h.div.class("events-controls").children(
    h.label.children(
      h.span.children("Search Events"),
      h.input
        .attrs({
          placeholder: "Reason, object or namespace",
          type: "search",
          value: search.filter ?? "",
        })
        .on("input", ({ value }) => ({
          _tag: "SearchChanged" as const,
          filter: value || undefined,
        }))
    ),
    h.label.children(
      h.span.children("Namespace"),
      h.select
        .attrs({ "aria-label": "Namespace" })
        .value(search.namespace ?? "")
        .on("change", ({ value }) => ({
          _tag: "SearchChanged" as const,
          namespace: value || undefined,
        }))
        .children(
          h.option.attrs({ value: "" }).children("All namespaces"),
          ...(search.namespace && !namespaces.includes(search.namespace)
            ? [
                h.option
                  .attrs({ value: search.namespace })
                  .children(search.namespace),
              ]
            : []),
          ...namespaces.map((ns) => h.option.attrs({ value: ns }).children(ns))
        )
    ),
    h.label.children(
      h.span.children("Type"),
      h.select
        .attrs({ "aria-label": "Event type" })
        .value(search.type ?? "")
        .on("change", ({ value }) => ({
          _tag: "SearchChanged" as const,
          type: value === "Warning" || value === "Normal" ? value : undefined,
        }))
        .children(
          h.option.attrs({ value: "" }).children("All types"),
          h.option.attrs({ value: "Warning" }).children("Warnings"),
          h.option.attrs({ value: "Normal" }).children("Normal")
        )
    ),
    h.label.children(
      h.span.children("Involved object"),
      h.input
        .attrs({
          placeholder: "Kind/name",
          type: "search",
          value: search.involved ?? "",
        })
        .on("input", ({ value }) => ({
          _tag: "SearchChanged" as const,
          involved: value || undefined,
        }))
    )
  );
  return h.section.class("page events-page").children(
    title(h),
    h.p
      .class("events-description")
      .children(
        "Observed Kubernetes Events from the shared cluster watch. This feed reflects currently retained API objects; it does not reconstruct earlier history."
      ),
    controls,
    h.p
      .attrs({ "aria-live": "polite", role: "status" })
      .class("events-freshness")
      .children(
        `${statusText(watch)} · last update ${watch.lastUpdatedAt ?? "unknown"} · ${events.length} of ${watch.events.length} Events`
      ),
    events.length === 0
      ? h.p
          .attrs({ role: "status" })
          .class("events-empty")
          .children(
            watch.events.length === 0
              ? "No current Events are observed."
              : "No Events match the current filters."
          )
      : h.div
          .class("events-list")
          .children(events.map((event) => eventCard(h, event)))
  );
});
const EventsPage = Page.make({
  init: () => ({}),
  update: {
    SearchChanged: ($, next) => {
      const { route } = $.props;
      if (route._tag !== "Events") {
        return $.model;
      }
      return $.run(
        Router.patchSearch(
          AppRoute,
          route,
          { ...route.search, ...next },
          { history: "push" }
        ).pipe(Command.asNoop)
      );
    },
  },
  view: (h) => {
    const reading = readStream(h.queries.events);
    if (
      reading.data === null ||
      (reading.data.status === "permission-denied" &&
        reading.data.lastUpdatedAt === null)
    ) {
      const denied = reading.data?.status === "permission-denied";
      return h.section
        .class("page events-page")
        .children(
          title(h),
          reading.state === "down" || denied
            ? h.div
                .attrs({ role: "alert" })
                .children(
                  denied
                    ? "Event access denied. Retry after cluster permissions are available."
                    : "Events are unavailable. Retry the shared Event watch.",
                  h.a
                    .attrs({ href: globalThis.location.href })
                    .children("Retry")
                )
            : h.p
                .attrs({ role: "status" })
                .children("Loading the shared Event watch…")
        );
    }
    if (reading.data.lastUpdatedAt === null && reading.state !== "down") {
      return h.section
        .class("page events-page")
        .children(
          title(h),
          h.p
            .attrs({ role: "status" })
            .children("Waiting for the initial Event snapshot…")
        );
    }
    return Events(
      h,
      reading.state === "down"
        ? { ...reading.data, status: "reconnecting" }
        : reading.data,
      h.props.route
    );
  },
});
export const EventsPageLive = EventsPage.pipe(
  Component.provide(WatchEvents.layer.pipe(Layer.provide(EventsClientLive)))
);
