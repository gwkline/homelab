import { Schema } from "effect";
import { Route } from "effect/ui";

import type { NavEntry } from "../registry/page.ts";

export const NamespacesRoute = Route.make("/namespaces", {
  search: {
    dir: Schema.optional(Schema.Literals(["asc", "desc"])),
    filter: Schema.optional(Schema.String),
    page: Schema.optional(Schema.String),
    phase: Schema.optional(Schema.String),
    sort: Schema.optional(
      Schema.Literals([
        "name",
        "phase",
        "labels",
        "pods",
        "services",
        "ready",
        "pending",
        "failed",
        "restarts",
      ])
    ),
  },
});
export const NamespaceRoute = Route.make("/namespaces/:namespace", {
  params: { namespace: Schema.String },
});
export const NamespacesNav: Omit<NavEntry, "href"> = {
  active: (route) => route._tag.startsWith("Namespace"),
  group: "Infrastructure",
  icon: "settings",
  label: "Namespaces",
};
