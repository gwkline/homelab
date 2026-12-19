import { Route } from "effect/ui";

import type { NavEntry } from "../registry/page.ts";

export const OverviewRoute = Route.make("/", {});
export const OverviewNav: Omit<NavEntry, "href"> = {
  active: (route) => route._tag === "Overview",
  group: "Home",
  icon: "layoutDashboard",
  label: "Overview",
};
