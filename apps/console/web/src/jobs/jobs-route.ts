import { Schema } from "effect";
import { Route } from "effect/ui";

import type { NavEntry } from "../registry/page.ts";

export const JobsRoute = Route.make("/jobs", {
  search: {
    filter: Schema.optional(Schema.String),
    namespace: Schema.optional(Schema.String),
    status: Schema.optional(
      Schema.Literals(["pods", "warning", "normal", "events"])
    ),
  },
});

export const JobRoute = Route.make("/jobs/:namespace/:kind/:name", {
  params: {
    kind: Schema.Literals(["Job", "CronJob"]),
    name: Schema.String,
    namespace: Schema.String,
  },
  search: {
    eventUid: Schema.optional(Schema.String),
    podUid: Schema.optional(Schema.String),
    uid: Schema.optional(Schema.String),
  },
});

export const JobsNav: Omit<NavEntry, "href"> = {
  active: (route) => route._tag === "Jobs" || route._tag === "Job",
  group: "Infrastructure",
  icon: "clock",
  label: "Jobs & CronJobs",
};
