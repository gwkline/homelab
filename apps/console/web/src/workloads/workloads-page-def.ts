import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { WatchPods } from "../pods/queries.ts";
import { AppRoute } from "../registry/routes.ts";

export const WorkloadsPageDef = Html.component({
  message: UiSchema.TaggedEnum({
    Changed: {
      filter: Schema.optional(Schema.String),
      namespace: Schema.optional(Schema.String),
      sort: Schema.optional(
        Schema.Literals(["name", "namespace", "kind", "pods", "health", "age"])
      ),
    },
  }),
  model: Schema.Struct({ version: Schema.Finite }),
  name: "WorkloadsPage",
  props: Schema.Struct({ route: AppRoute }),
  queries: { pods: { args: () => ({}), query: WatchPods } },
});
