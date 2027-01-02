import { Route } from "effect/ui";

import type { NavEntry } from "../registry/page.ts";

export const PersonalRoute = Route.make("/personal");
export const PersonalTasksRoute = Route.make("/personal/tasks");
export const PersonalTrackerRoute = Route.make("/personal/tracker");

export const PersonalNav: Omit<NavEntry, "href"> = {
  active: (route) =>
    route._tag === "Personal" ||
    route._tag === "PersonalTasks" ||
    route._tag === "PersonalTracker" ||
    route._tag === "Executor",
  group: "Home",
  icon: "layoutDashboard",
  label: "Personal",
};
