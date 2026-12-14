import { Route } from "effect/ui";

import type { NavEntry } from "../registry/page.ts";

export const KnowledgeRoute = Route.make("/knowledge");

export const KnowledgeNav: Omit<NavEntry, "href"> = {
  active: (route) => route._tag === "Knowledge",
  group: "Reference",
  icon: "search",
  label: "Knowledge",
};
