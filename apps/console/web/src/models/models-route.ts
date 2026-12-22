import { Route } from "effect/ui";

import type { NavEntry } from "../registry/page.ts";

export const ModelsRoute = Route.make("/models");

export const ModelsNav: Omit<NavEntry, "href"> = {
  active: (route) => route._tag === "Models",
  group: "Home",
  icon: "cpu",
  label: "Models",
};
