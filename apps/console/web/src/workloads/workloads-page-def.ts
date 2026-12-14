import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { savedViewsChild } from "../collection-saved-views/component.ts";
import { AppRoute } from "../registry/routes.ts";
import { WatchWorkloads } from "./workloads-queries.ts";

export const WorkloadsPageDef = Html.component({
  children: ($) => ({
    savedViews: savedViewsChild(
      $.props.route._tag === "Workloads" ? "workloads" : null,
      $.props.route._tag === "Workloads" ? $.props.route.search : {}
    ),
  }),
  message: UiSchema.TaggedEnum({
    Changed: {
      filter: Schema.optional(Schema.String),
      namespace: Schema.optional(Schema.String),
      revisions: Schema.optional(Schema.Literals(["all"])),
      sort: Schema.optional(
        Schema.Literals([
          "name",
          "namespace",
          "kind",
          "pods",
          "health",
          "age",
          "readiness",
        ])
      ),
    },
  }),
  model: Schema.Struct({ version: Schema.Finite }),
  name: "WorkloadsPage",
  props: Schema.Struct({ route: AppRoute }),
  queries: { workloads: { args: () => ({}), query: WatchWorkloads } },
});
