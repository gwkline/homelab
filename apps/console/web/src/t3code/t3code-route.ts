import { Route } from "effect/ui";

import type { NavEntry } from "../registry/page.ts";

export const T3CodeRoute = Route.make("/t3code", {});

export const T3CodeNav: Omit<NavEntry, "href"> = {
  active: (route) => route._tag === "T3Code",
  group: "Home",
  icon: "command",
  label: "T3 Code",
};
