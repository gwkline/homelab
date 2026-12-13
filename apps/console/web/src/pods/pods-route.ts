import { Schema } from "effect";
import { Route } from "effect/ui";

import type { NavEntry } from "../registry/page.ts";

export const PodsRoute = Route.make("/pods", {
  search: {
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
});

export const PodRoute = Route.make("/pods/:namespace/:name", {
  params: { name: Schema.String, namespace: Schema.String },
});

export const PodsNav: Omit<NavEntry, "href"> = {
  active: (route) => route._tag === "Pods",
  group: "Infrastructure",
  icon: "server",
  label: "Pods",
};
