import { Schema } from "effect";
import { Route } from "effect/ui";

import type { NavEntry } from "../registry/page.ts";

export const NamespacesRoute = Route.make("/namespaces", {
  search: {
    dir: Schema.optional(Schema.Literals(["asc", "desc"])),
    filter: Schema.optional(Schema.String),
    page: Schema.optional(Schema.String),
    sort: Schema.optional(
      Schema.Literals([
        "name",
        "pods",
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
  active: (route) => route._tag === "Namespaces" || route._tag === "Namespace",
  group: "Infrastructure",
  icon: "server",
  label: "Namespaces",
};
