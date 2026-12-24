import { PageHeader } from "@homelab/design/PageHeader";
import { Layer } from "effect";
import { Component, Command, Router } from "effect/ui";

import { readStream } from "../data/reading.ts";
import { EventsClientLive } from "../events/events-client.ts";
import { WatchEvents } from "../events/queries.ts";
import { WatchPods } from "../pods/watch-pods.ts";
import { AppRoute } from "../registry/routes.ts";
import { JobDetail } from "./job-detail.ts";
import { JobsClientLive } from "./jobs-client.ts";
import { JobsCollection } from "./jobs-collection.ts";
import { activityOf } from "./jobs-model.ts";
import { JobsPageDef } from "./jobs-page-def.ts";
import { WatchBatch } from "./jobs-queries.ts";

import "./jobs.css";

const Page = JobsPageDef;

const JobsPage = Page.make({
  init: () => ({}),
  update: {
    // Kept in the history entry so Back returns to the same disclosure.
    ActivityToggled: ($, { activity }) => {
      const { route } = $.props;
      return route._tag === "Jobs"
        ? $.run(
            Router.patchSearch(AppRoute, route, { activity }).pipe(
              Command.asNoop
            )
          )
        : $.model;
    },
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
    const batchReading = readStream(h.queries.batch);
    const pods = podsReading.data;
    const events = eventsReading.data;
    const batch = batchReading.data
      ? {
          ...batchReading.data,
          cronJobStatus:
            batchReading.state === "down"
              ? ("reconnecting" as const)
              : batchReading.data.cronJobStatus,
          jobStatus:
            batchReading.state === "down"
              ? ("reconnecting" as const)
              : batchReading.data.jobStatus,
          status:
            batchReading.state === "down"
              ? ("reconnecting" as const)
              : batchReading.data.status,
        }
      : null;
    if (!pods || !events || !batch) {
      return h.section
        .class("page jobs-page")
        .children(
          PageHeader(h, { title: "Automations" }),
          h.p.attrs({ role: "status" }).children("Loading automations…")
        );
    }
    const { route } = h.props;
    if (route._tag === "Job") {
      return JobDetail(h, route, activityOf(pods.pods, events.events), batch);
    }
    if (route._tag !== "Jobs") {
      return h.p.attrs({ role: "status" }).children("Opening automations…");
    }
    return JobsCollection(
      h,
      podsReading.state === "down" ? { ...pods, status: "reconnecting" } : pods,
      eventsReading.state === "down"
        ? { ...events, status: "reconnecting" }
        : events,
      route,
      batch
    );
  },
});

export const JobsPageLive = JobsPage.pipe(
  Component.provide(
    Layer.mergeAll(
      WatchPods.layer,
      WatchBatch.layer.pipe(Layer.provide(JobsClientLive)),
      WatchEvents.layer.pipe(Layer.provide(EventsClientLive))
    )
  )
);
