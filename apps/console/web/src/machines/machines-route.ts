// The machines list's route piece and its sidebar entry: the whole
// view state in the URL (sort, filter). A leaf module — it imports
// nothing from the registry, so the union can compose from it without
// a cycle.
import { Schema } from "effect";
import { Route } from "effect/ui";

import type { NavEntry } from "../registry/page.ts";

export const MachinesRoute = Route.make("/machines", {
  search: {
    capacity: Schema.optional(Schema.Literals(["cpu", "memory", "disk"])),
    dir: Schema.optional(Schema.Literals(["asc", "desc"])),
    filter: Schema.optional(Schema.String),
    page: Schema.optional(Schema.String),
    pageSize: Schema.optional(
      Schema.Literals(["2", "5", "10", "25", "50", "100"])
    ),
    readiness: Schema.optional(Schema.Literals(["ready", "not-ready"])),
    role: Schema.optional(Schema.String),
    sort: Schema.optional(
      Schema.Literals([
        "name",
        "status",
        "roles",
        "ip",
        "cpu",
        "memory",
        "disk",
        "age",
        "change",
      ])
    ),
    unhealthy: Schema.optional(Schema.Literals(["true"])),
  },
});

// This page's sidebar entry. Its route is current on the list and the
// detail alike; the predicate is structural on the tag, so the entry
// stays a leaf. The registry binds the href from the union member.
export const MachinesNav: Omit<NavEntry, "href"> = {
  active: (route) => route._tag === "Machine" || route._tag === "Machines",
  group: "Infrastructure",
  icon: "server",
  label: "Machines",
};
