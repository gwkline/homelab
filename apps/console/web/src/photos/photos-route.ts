import { Schema } from "effect";
import { Route } from "effect/ui";

import type { NavEntry } from "../registry/page.ts";

export const PhotosRoute = Route.make("/photos", {
  search: {
    album: Schema.optional(Schema.String),
    favorite: Schema.optional(Schema.Literals(["true"])),
    q: Schema.optional(Schema.String),
    view: Schema.optional(Schema.Literals(["albums"])),
  },
});

export const PhotosNav: Omit<NavEntry, "href"> = {
  active: (route) => route._tag === "Photos",
  group: "Home",
  icon: "layoutDashboard",
  label: "Photos",
};
