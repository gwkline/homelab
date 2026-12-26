import { Schema } from "effect";
import { Route } from "effect/ui";

import type { NavEntry } from "../registry/page.ts";

export const StorageRoute = Route.make("/storage", {
  search: {
    backNamespace: Schema.optional(Schema.String),
    backNode: Schema.optional(Schema.String),
    claim: Schema.optional(Schema.String),
    dir: Schema.optional(Schema.Literals(["asc", "desc"])),
    disk: Schema.optional(Schema.String),
    diskDir: Schema.optional(Schema.Literals(["asc", "desc"])),
    diskSort: Schema.optional(Schema.Literals(["growth", "label"])),
    filter: Schema.optional(Schema.String),
    map: Schema.optional(Schema.Literal("growth")),
    namespace: Schema.optional(Schema.String),
    node: Schema.optional(Schema.String),
    page: Schema.optional(Schema.String),
    pageSize: Schema.optional(Schema.Literals(["10", "25", "50", "100"])),
    range: Schema.optional(Schema.Literals(["1h", "6h", "24h", "7d"])),
    returnTo: Schema.optional(Schema.Literal("volume-row")),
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
  group: "Home",
  icon: "hardDrive",
  label: "Storage",
};
