import { Route } from "effect/ui";

import type { NavEntry } from "../registry/page.ts";

export const HermesRoute = Route.make("/hermes", {});

export const HermesNav: Omit<NavEntry, "href"> = {
  active: (route) => route._tag === "Hermes",
  group: "Home",
  icon: "activity",
  label: "Hermes",
};
