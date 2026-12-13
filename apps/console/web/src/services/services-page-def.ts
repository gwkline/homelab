import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { AppRoute } from "../registry/routes.ts";
import { WatchServices } from "./queries.ts";

export const ServicesPageDef = Html.component({
  message: UiSchema.TaggedEnum({
    SearchChanged: {
      filter: Schema.optional(Schema.String),
      namespace: Schema.optional(Schema.String),
      sort: Schema.optional(
        Schema.Literals([
          "name",
          "name-desc",
          "namespace",
          "namespace-desc",
          "type",
          "type-desc",
        ])
      ),
      type: Schema.optional(
        Schema.Literals([
          "ClusterIP",
          "NodePort",
          "LoadBalancer",
          "ExternalName",
        ])
      ),
    },
  }),
  model: Schema.Struct({}),
  name: "ServicesPage",
  props: Schema.Struct({ route: AppRoute }),
  queries: { services: { args: () => ({}), query: WatchServices } },
});
