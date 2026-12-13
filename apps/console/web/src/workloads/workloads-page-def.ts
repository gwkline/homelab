import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { AppRoute } from "../registry/routes.ts";
import { WatchWorkloads } from "./workloads-queries.ts";

export const WorkloadsPageDef = Html.component({
  message: UiSchema.TaggedEnum({
    Changed: {
      filter: Schema.optional(Schema.String),
      namespace: Schema.optional(Schema.String),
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
