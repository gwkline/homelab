import { Route } from "effect/ui";

import type { NavEntry } from "../registry/page.ts";

export const PersonalRoute = Route.make("/personal");

export const PersonalNav: Omit<NavEntry, "href"> = {
  active: (route) => route._tag === "Personal",
  group: "Home",
  icon: "layoutDashboard",
  label: "Personal",
};
