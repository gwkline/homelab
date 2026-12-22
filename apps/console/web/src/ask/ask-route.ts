import { Route } from "effect/ui";

import type { NavEntry } from "../registry/page.ts";

export const AskRoute = Route.make("/ask");

export const AskNav: Omit<NavEntry, "href"> = {
  active: (route) => route._tag === "Ask",
  group: "Home",
  icon: "activity",
  label: "Ask the homelab",
};
