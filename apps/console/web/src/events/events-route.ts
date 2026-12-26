import { Schema } from "effect";
import { Route } from "effect/ui";

import type { NavEntry } from "../registry/page.ts";

export const EventsRoute = Route.make("/events", {
  search: {
    filter: Schema.optional(Schema.String),
    interval: Schema.optional(Schema.String),
    involved: Schema.optional(Schema.String),
    kind: Schema.optional(Schema.String),
    namespace: Schema.optional(Schema.String),
    objectNamespace: Schema.optional(Schema.String),
    objectUid: Schema.optional(Schema.String),
    selected: Schema.optional(Schema.String),
    type: Schema.optional(Schema.Literals(["Warning", "Normal"])),
  },
});
export const EventsNav: Omit<NavEntry, "href"> = {
  active: (route) => route._tag === "Events" || route._tag === "Logs",
  group: "Home",
  icon: "activity",
  label: "Activity",
};
