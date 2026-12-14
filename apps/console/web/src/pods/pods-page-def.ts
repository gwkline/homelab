import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { WatchEvents } from "../events/queries.ts";
import { AppRoute } from "../registry/routes.ts";
import { WatchPod } from "./pod-detail-queries.ts";
import { WatchPods } from "./queries.ts";

export const PodsPageDef = Html.component({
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
    events: {
      args: ({ props }) => (props.route._tag === "Pod" ? {} : undefined),
      query: WatchEvents,
    },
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
