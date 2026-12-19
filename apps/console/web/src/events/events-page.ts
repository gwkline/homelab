// slop: the event timeline keeps its typed filter projection and card navigation together.
import type { EventsWatch } from "@homelab/api/events";
import { CollectionToolbar } from "@homelab/design/CollectionToolbar";
import { Layer } from "effect";
import { Component, Command, Router } from "effect/ui";
import type { Html } from "effect/ui/html";

import { readStream } from "../data/reading.ts";
import { AppRoute } from "../registry/routes.ts";
import { eventCard } from "./event-card.ts";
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
        .children(h.h1.class("page-title").children("Activity"))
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
      (search.objectUid === undefined ||
        event.involvedUid === search.objectUid) &&
      (search.involved === undefined ||
        `${event.involvedKind}/${event.involvedName}`
          .toLocaleLowerCase()
          .includes(search.involved.toLocaleLowerCase())) &&
      (search.filter === undefined ||
        `${event.reason} ${event.involvedKind} ${event.involvedName} ${event.involvedNamespace ?? ""}`
          .toLocaleLowerCase()
          .includes(search.filter.toLocaleLowerCase()))
  );
// slop: the event view combines five independent, URL-scoped filter dimensions.
const Events = Page.fragment((h, watch: EventsWatch, route: AppRoute) => {
  const search = routeFilter(route);
  const namespaces = [
    ...new Set(watch.events.map((event) => event.namespace)),
  ].toSorted();
  const events = eventsFor(watch, search);
  const controls = CollectionToolbar(h, {
    active: [
      ...(search.filter
        ? [{ id: "filter", label: "Search", value: search.filter }]
        : []),
      ...(search.namespace
        ? [{ id: "namespace", label: "Namespace", value: search.namespace }]
        : []),
      ...(search.type
        ? [{ id: "type", label: "Type", value: search.type }]
        : []),
      ...(search.involved
        ? [{ id: "involved", label: "Object", value: search.involved }]
        : []),
      ...(search.objectNamespace
        ? [
            {
              id: "objectNamespace",
              label: "Object namespace",
              value: search.objectNamespace,
            },
          ]
        : []),
      ...(search.objectUid
        ? [{ id: "objectUid", label: "Object UID", value: search.objectUid }]
        : []),
    ],
    filters: h.div.class("events-controls").children(
      h.label.children(
        h.span.children("Namespace"),
        h.select
          .attr("data-filter", "namespace")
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
            ...namespaces.map((ns) =>
              h.option.attrs({ value: ns }).children(ns)
            )
          )
      ),
      h.label.children(
        h.span.children("Type"),
        h.select
          .attr("data-filter", "type")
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
            "data-filter": "involved",
            placeholder: "Kind/name",
            type: "search",
            value: search.involved ?? "",
          })
          .on("input", ({ value }) => ({
            _tag: "SearchChanged" as const,
            involved: value || undefined,
          }))
      ),
      ...(["objectNamespace", "objectUid"] as const).map((key) =>
        search[key] === undefined
          ? null
          : h.label.children(
              h.span.children(
                key === "objectUid" ? "Object UID" : "Object namespace"
              ),
              h.input
                .attrs({ "data-filter": key, type: "text", value: search[key] })
                .on("input", ({ value }) => ({
                  _tag: "SearchChanged" as const,
                  [key]: value || undefined,
                }))
            )
      )
    ),
    id: "events-filter",
    label: "Search Events",
    onClear: () => ({
      _tag: "SearchChanged" as const,
      filter: undefined,
      involved: undefined,
      namespace: undefined,
      objectNamespace: undefined,
      objectUid: undefined,
      type: undefined,
    }),
    onRemove: (id) => {
      if (id === "filter") {
        return { _tag: "SearchChanged" as const, filter: undefined };
      }
      if (id === "namespace") {
        return { _tag: "SearchChanged" as const, namespace: undefined };
      }
      if (id === "type") {
        return { _tag: "SearchChanged" as const, type: undefined };
      }
      if (id === "involved") {
        return { _tag: "SearchChanged" as const, involved: undefined };
      }
      return id === "objectUid"
        ? { _tag: "SearchChanged" as const, objectUid: undefined }
        : { _tag: "SearchChanged" as const, objectNamespace: undefined };
    },
    onSearch: (value) => ({
      _tag: "SearchChanged" as const,
      filter: value || undefined,
    }),
    placeholder: "Reason, object or namespace",
    savedViews: h.children.savedViews(),
    search: search.filter ?? "",
  });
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
        `${watch.status === "live" ? "" : `${statusText(watch)} · `}${events.length} of ${watch.events.length} Events`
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
          h.children.savedViews(),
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
          h.children.savedViews(),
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
