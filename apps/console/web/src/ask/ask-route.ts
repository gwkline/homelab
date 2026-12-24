import { Route } from "effect/ui";

import type { NavEntry } from "../registry/page.ts";

export const AskRoute = Route.make("/ask");

export const AskNav: Omit<NavEntry, "href"> = {
  active: (route) => route._tag === "Ask" || route._tag === "Models",
  group: "Home",
  icon: "messageSquare",
  label: "Chat",
};
