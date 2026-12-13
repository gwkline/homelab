import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { AppRoute } from "../registry/routes.ts";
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
  queries: { pods: { args: () => ({}), query: WatchPods } },
});
