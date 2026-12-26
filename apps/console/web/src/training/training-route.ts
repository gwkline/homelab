import { Route } from "effect/ui";

import type { NavEntry } from "../registry/page.ts";

export const TrainingRoute = Route.make("/training");

export const TrainingNav: Omit<NavEntry, "href"> = {
  active: (route) => route._tag === "Training",
  group: "Home",
  icon: "activity",
  label: "Training",
};
