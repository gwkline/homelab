import { Schema } from "effect";
import { Route } from "effect/ui";

import type { NavEntry } from "../registry/page.ts";

export const IssuesRoute = Route.make("/issues", {
  search: {
    filter: Schema.optional(Schema.String),
    namespace: Schema.optional(Schema.String),
    status: Schema.optional(
      Schema.Literals(["unhealthy", "unscheduled", "unready", "restarts"])
    ),
  },
});

export const IssuesNav: Omit<NavEntry, "href"> = {
  active: (route) => route._tag === "Issues",
  group: "Infrastructure",
  icon: "triangleAlert",
  label: "Issues",
};
