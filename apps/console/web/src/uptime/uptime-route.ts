import { Schema } from "effect";
import { Route } from "effect/ui";

import type { NavEntry } from "../registry/page.ts";

export const UptimeSort = Schema.Literals(["name", "uptime"]);

export const UptimeRoute = Route.make("/uptime", {
  search: {
    days: Schema.optional(Schema.Literals(["7", "30"])),
    history: Schema.optional(Schema.Literals(["shown"])),
    infra: Schema.optional(Schema.Literals(["all"])),
    q: Schema.optional(Schema.String),
    sort: Schema.optional(UptimeSort),
    status: Schema.optional(Schema.String),
  },
});

export const UptimeNav: Omit<NavEntry, "href"> = {
  active: (route) => route._tag === "Uptime",
  group: "Home",
  icon: "activity",
  label: "Uptime",
};
