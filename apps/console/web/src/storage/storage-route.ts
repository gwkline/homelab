import { Schema } from "effect";
import { Route } from "effect/ui";

import type { NavEntry } from "../registry/page.ts";

export const StorageRoute = Route.make("/storage", {
  search: {
    claim: Schema.optional(Schema.String),
    dir: Schema.optional(Schema.Literals(["asc", "desc"])),
    filter: Schema.optional(Schema.String),
    namespace: Schema.optional(Schema.String),
    page: Schema.optional(Schema.String),
    pageSize: Schema.optional(Schema.Literals(["10", "25", "50", "100"])),
    sort: Schema.optional(
      Schema.Literals([
        "claim",
        "namespace",
        "used",
        "available",
        "capacity",
        "utilization",
        "growth",
      ])
    ),
  },
});

export const StorageNav: Omit<NavEntry, "href"> = {
  active: (route) => route._tag === "Storage",
  group: "Infrastructure",
  icon: "database",
  label: "Storage",
};
