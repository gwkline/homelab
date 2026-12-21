import { Schema } from "effect";
import { Route } from "effect/ui";

import type { NavEntry } from "../registry/page.ts";

export const ServicesRoute = Route.make("/services", {
  search: {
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
      Schema.Literals(["ClusterIP", "NodePort", "LoadBalancer", "ExternalName"])
    ),
  },
});

export const ServiceRoute = Route.make("/services/:namespace/:name", {
  params: { name: Schema.String, namespace: Schema.String },
});

export const ServicesNav: Omit<NavEntry, "href"> = {
  active: (route) => route._tag === "Services" || route._tag === "Service",
  group: "Infrastructure",
  icon: "network",
  label: "Network",
};
