import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { WatchEvents } from "../events/queries.ts";
import { WatchPods } from "../pods/watch-pods.ts";
import { AppRoute } from "../registry/routes.ts";
import { WatchBatch } from "./jobs-queries.ts";

export const JobsPageDef = Html.component({
  message: UiSchema.TaggedEnum({
    SearchChanged: {
      filter: Schema.optional(Schema.String),
      namespace: Schema.optional(Schema.String),
      status: Schema.optional(
        Schema.Literals(["pods", "warning", "normal", "events"])
      ),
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
