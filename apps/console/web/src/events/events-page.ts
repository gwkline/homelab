import type { EventsWatch } from "@homelab/api/events";
import { EmptyState } from "@homelab/design/EmptyState";
import { PageHeader } from "@homelab/design/PageHeader";
import { PageLayout } from "@homelab/design/PageLayout";
import { Layer } from "effect";
import { Component, Command, Router } from "effect/ui";

import { readStream } from "../data/reading.ts";
import { AuditQueries } from "../list-action-audit.ts";
import { AppRoute } from "../registry/routes.ts";
import { ActionAudit } from "./action-audit.ts";
import { ActivityStrip } from "./activity-strip.ts";
import { withinInterval } from "./activity-window.ts";
import { EventCard, matchesActivity } from "./event-card.ts";
import { EventInspector } from "./event-inspector.ts";
import { EventsClientLive } from "./events-client.ts";
import { EventsFilters } from "./events-filters.ts";
import { EventsPageDef } from "./events-page-def.ts";
import { WatchEvents } from "./queries.ts";

import "./events.css";

const Page = EventsPageDef;
const statusText = (watch: EventsWatch) => {
  if (watch.status === "live") {
    return "Live Events stream";
  }
  if (watch.status === "unconfirmed") {
    return "Not confirmed live · showing the latest events received";
  }
  if (watch.status === "reconnecting") {
    return "Reconnecting · showing the last update";
  }
  return "Event access denied · showing the last update";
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
      (search.kind === undefined || event.involvedKind === search.kind) &&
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
      (search.filter === undefined || matchesActivity(event, search.filter))
  );

const Events = Page.fragment((h, watch: EventsWatch, route: AppRoute) => {
  const search = routeFilter(route);
  const namespaces = [
    ...new Set(watch.events.map((event) => event.namespace)),
  ].toSorted();
  const kinds = [
    ...new Set(watch.events.map((event) => event.involvedKind)),
  ].toSorted();
  const scopeForSeverity = withinInterval(
    eventsFor(watch, { ...search, type: undefined }),
    search.interval
  );
  const scopeForSubjects = withinInterval(
    eventsFor(watch, {
      ...search,
      involved: undefined,
      objectNamespace: undefined,
      objectUid: undefined,
    }),
    search.interval
  );
  const matching = eventsFor(watch, search);
  const events = withinInterval(matching, search.interval);
  const selected = events.find((event) => event.uid === search.selected);
  const statusPrefix = watch.status === "live" ? "" : `${statusText(watch)} · `;

  return PageLayout(h, {
    body: h.div.class("events-stream").children(
      ActionAudit(h),
      ActivityStrip(h, {
        allMatching: matching,
        displayedCount: events.length,
        scopeForSeverity,
        scopeForSubjects,
        search,
        statusPrefix,
        totalCount: watch.events.length,
      }),
      search.selected && !selected
        ? h.p
            .class("events-selection-notice")
            .attrs({ role: "status" })
            .children("The selected event is no longer in this view.")
        : null,
      events.length === 0
        ? EmptyState(h, {
            action:
              watch.events.length > 0
                ? {
                    label: "Clear filters",
                    onClick: {
                      _tag: "SearchChanged",
                      filter: undefined,
                      interval: undefined,
                      involved: undefined,
                      kind: undefined,
                      namespace: undefined,
                      objectNamespace: undefined,
                      objectUid: undefined,
                      type: undefined,
                    },
                  }
                : undefined,
            icon: "activity",
            reason:
              watch.events.length === 0
                ? "No retained events."
                : "No events match these filters.",
          })
        : h.div
            .class("events-list")
            .children(
              events.map((event) =>
                EventCard(h, event, event.uid === selected?.uid)
              )
            )
    ),
    layout: "inspector",
    supporting: selected ? EventInspector(h, selected, events) : null,
    title: "Activity",
    toolbar: EventsFilters(h, { kinds, namespaces, search }),
  });
});

const EventsPage = Page.make({
  init: () => ({}),
  update: {
    Inspect: ($, { selected }) => {
      const { route } = $.props;
      if (route._tag !== "Events") {
        return $.model;
      }
      return $.run(
        Router.patchSearch(
          AppRoute,
          route,
          { selected },
          { history: "replace" }
        ).pipe(Command.asNoop)
      );
    },
    SearchChanged: ($, next) => {
      const { route } = $.props;
      if (route._tag !== "Events") {
        return $.model;
      }
      return $.run(
        Router.patchSearch(
          AppRoute,
          route,
          { ...route.search, ...next, selected: undefined },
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
          PageHeader(h, { title: "Activity" }),
          ActionAudit(h),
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
          PageHeader(h, { title: "Activity" }),
          ActionAudit(h),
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
  Component.provide([
    AuditQueries,
    WatchEvents.layer.pipe(Layer.provide(EventsClientLive)),
  ])
);
