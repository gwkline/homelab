// The gallery's route piece: a leaf beside the pages, so the registry
// composes it like any other slice.
import { Schema } from "effect";
import { Route } from "effect/ui";

export const GalleryRoute = Route.make("/gallery", {
  search: {
    theme: Schema.optional(Schema.Literals(["light", "dark"])),
  },
});
