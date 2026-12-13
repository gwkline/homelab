import { PageHeader } from "@homelab/design/PageHeader";
import { Layer } from "effect";
import { Component, Command, Router } from "effect/ui";

import { readStream } from "../data/reading.ts";
import { EventsClientLive } from "../events/events-client.ts";
import { WatchEvents } from "../events/queries.ts";
import { WatchPods } from "../pods/watch-pods.ts";
import { AppRoute } from "../registry/routes.ts";
import { JobDetail } from "./job-detail.ts";
import { JobsCollection } from "./jobs-collection.ts";
import { activityOf } from "./jobs-model.ts";
import { JobsPageDef } from "./jobs-page-def.ts";

import "./jobs.css";

const Page = JobsPageDef;

const JobsPage = Page.make({
  init: () => ({}),
  update: {
    SearchChanged: ($, next) => {
      const { route } = $.props;
      if (route._tag !== "Jobs") {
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
    const podsReading = readStream(h.queries.pods);
    const eventsReading = readStream(h.queries.events);
    const pods = podsReading.data;
    const events = eventsReading.data;
    if (!pods || !events) {
      return h.section
        .class("page jobs-page")
        .children(
          PageHeader(h, { title: "Jobs & CronJobs" }),
          h.p
            .attrs({ role: "status" })
            .children("Waiting for observed Pod and Event sources…")
        );
    }
    const { route } = h.props;
    if (route._tag === "Job") {
      return JobDetail(h, route, activityOf(pods.pods, events.events));
    }
    if (route._tag !== "Jobs") {
      return h.p.attrs({ role: "status" }).children("Opening Jobs collection…");
    }
    return JobsCollection(
      h,
      podsReading.state === "down" ? { ...pods, status: "reconnecting" } : pods,
      eventsReading.state === "down"
        ? { ...events, status: "reconnecting" }
        : events,
      route
    );
  },
});

export const JobsPageLive = JobsPage.pipe(
  Component.provide(
    Layer.mergeAll(
      WatchPods.layer,
      WatchEvents.layer.pipe(Layer.provide(EventsClientLive))
    )
  )
);
