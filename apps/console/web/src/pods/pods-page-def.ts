import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { savedViewsChild } from "../collection-saved-views/component.ts";
import { AppRoute } from "../registry/routes.ts";
import { WatchPod, WatchPods } from "./queries.ts";

export const PodsPageDef = Html.component({
  children: ($) => ({
    savedViews: savedViewsChild(
      $.props.route._tag === "Pods" ? "pods" : null,
      $.props.route._tag === "Pods" ? $.props.route.search : {}
    ),
  }),
  message: UiSchema.TaggedEnum({
    SearchChanged: {
      dir: Schema.optional(Schema.Literals(["asc", "desc"])),
      filter: Schema.optional(Schema.String),
      namespace: Schema.optional(Schema.String),
      page: Schema.optional(Schema.String),
      sort: Schema.optional(
        Schema.Literals([
          "name",
          "namespace",
          "phase",
          "readiness",
          "restarts",
          "node",
        ])
      ),
    },
  }),
  model: Schema.Struct({ version: Schema.Finite }),
  name: "PodsPage",
  props: Schema.Struct({ route: AppRoute }),
  queries: {
    pod: {
      args: ({ props }) =>
        props.route._tag === "Pod"
          ? {
              name: props.route.params.name,
              namespace: props.route.params.namespace,
            }
          : undefined,
      query: WatchPod,
    },
    pods: { args: () => ({}), query: WatchPods },
  },
});
