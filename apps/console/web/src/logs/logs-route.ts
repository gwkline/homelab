import { Route } from "effect/ui";

import type { NavEntry } from "../registry/page.ts";

export const LogsRoute = Route.make("/logs");

export const LogsNav: Omit<NavEntry, "href"> = {
  active: (route) => route._tag === "Logs",
  group: "Home",
  icon: "search",
  label: "Logs",
};
