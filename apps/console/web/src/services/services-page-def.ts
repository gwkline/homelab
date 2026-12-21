import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { savedViewsChild } from "../collection-saved-views/component.ts";
import { AppRoute } from "../registry/routes.ts";
import { WatchServices } from "./queries.ts";

export const ServicesPageDef = Html.component({
  children: ($) => ({
    savedViews: savedViewsChild(
      $.props.route._tag === "Services" ? "services" : null,
      $.props.route._tag === "Services"
        ? { ...$.props.route.search, selected: undefined }
        : {}
    ),
  }),
  message: UiSchema.TaggedEnum({
    SearchChanged: {
      filter: Schema.optional(Schema.String),
      namespace: Schema.optional(Schema.String),
      review: Schema.optional(Schema.Literal("needed")),
      selected: Schema.optional(Schema.String),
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
