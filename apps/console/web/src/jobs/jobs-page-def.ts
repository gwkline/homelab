import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { batchActions } from "../action-choices.ts";
import { detailActions } from "../action-controls.ts";
import { savedViewsChild } from "../collection-saved-views/component.ts";
import { readStream } from "../data/reading.ts";
import { WatchEvents } from "../events/queries.ts";
import { WatchPods } from "../pods/watch-pods.ts";
import { AppRoute } from "../registry/routes.ts";
import { WatchBatch } from "./jobs-queries.ts";
import { ActivityDisclosure, JobStatusFilter } from "./jobs-route.ts";
import { selectedAutomation } from "./selected-automation.ts";

export const JobsPageDef = Html.component({
  children: ($) => ({
    actions: (() => {
      const { route } = $.props;
      const reading = readStream($.queries.batch);
      if (route._tag !== "Job" || reading.state === "down" || !reading.data) {
        return false;
      }
      const { cron, inventoryStatus, job } = selectedAutomation(
        route,
        reading.data
      );
      return (
        inventoryStatus === "live" && detailActions(batchActions(job, cron))
      );
    })(),
    savedViews: savedViewsChild(
      $.props.route._tag === "Jobs" ? "jobs" : null,
      // A saved filter leaves the disclosure to open on its own matches.
      $.props.route._tag === "Jobs"
        ? { ...$.props.route.search, activity: undefined }
        : {}
    ),
  }),
  message: UiSchema.TaggedEnum({
    ActivityToggled: { activity: ActivityDisclosure },
    SearchChanged: {
      filter: Schema.optional(Schema.String),
      namespace: Schema.optional(Schema.String),
      status: Schema.optional(JobStatusFilter),
    },
  }),
  model: Schema.Struct({}),
  name: "JobsPage",
  props: Schema.Struct({ route: AppRoute }),
  queries: {
    batch: { args: () => ({}), query: WatchBatch },
    events: { args: () => ({}), query: WatchEvents },
    pods: { args: () => ({}), query: WatchPods },
  },
});
