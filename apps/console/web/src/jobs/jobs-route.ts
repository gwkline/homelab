import { Schema } from "effect";
import { Route } from "effect/ui";

import type { NavEntry } from "../registry/page.ts";

export const JobStatusFilter = Schema.Literals([
  "pods",
  "warning",
  "normal",
  "events",
  "failed",
  "running",
  "succeeded",
  "unknown",
]);
export const ActivityDisclosure = Schema.Literals(["open", "closed"]);
export const outcomes = {
  failed: "Failed",
  running: "Running",
  succeeded: "Succeeded",
  unknown: "Result unknown",
} as const;
export const isOutcome = (
  status: string | undefined
): status is keyof typeof outcomes =>
  status !== undefined && Object.hasOwn(outcomes, status);

export const JobsRoute = Route.make("/jobs", {
  search: {
    activity: Schema.optional(ActivityDisclosure),
    filter: Schema.optional(Schema.String),
    namespace: Schema.optional(Schema.String),
    status: Schema.optional(JobStatusFilter),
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
  group: "Home",
  icon: "clock",
  label: "Automations",
};
