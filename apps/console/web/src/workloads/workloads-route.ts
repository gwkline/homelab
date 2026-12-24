import { Schema } from "effect";
import { Route } from "effect/ui";

import type { NavEntry } from "../registry/page.ts";

export const WorkloadsRoute = Route.make("/workloads/*", {
  params: { "*": Schema.String },
  search: { state: Schema.optional(Schema.String) },
});

export const WorkloadsNav: Omit<NavEntry, "href"> = {
  active: (route) =>
    route._tag === "Workloads" ||
    route._tag === "T3Code" ||
    route._tag === "Hermes",
  group: "Home",
  icon: "memoryStick",
  label: "Apps",
};
