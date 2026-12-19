import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { savedViewsChild } from "../collection-saved-views/component.ts";
import { WatchPods } from "../pods/queries.ts";
import { AppRoute } from "../registry/routes.ts";
import { reasons } from "./issues-data.ts";

export const IssuesPageDef = Html.component({
  children: ($) => ({
    savedViews: savedViewsChild(
      $.props.route._tag === "Issues" ? "issues" : null,
      $.props.route._tag === "Issues"
        ? { ...$.props.route.search, selected: undefined }
        : {}
    ),
  }),
  message: UiSchema.TaggedEnum({
    Inspect: { selected: Schema.optional(Schema.String) },
    SearchChanged: {
      filter: Schema.optional(Schema.String),
      namespace: Schema.optional(Schema.String),
      reason: Schema.optional(Schema.Literals(reasons)),
      status: Schema.optional(
        Schema.Literals(["unhealthy", "unscheduled", "unready", "restarts"])
      ),
    },
  }),
  model: Schema.Struct({ version: Schema.Finite }),
  name: "PodIssuesPage",
  props: Schema.Struct({ route: AppRoute }),
  queries: { pods: { args: () => ({}), query: WatchPods } },
});
