// The machine detail page's route piece, keyed by machine name, so
// leaving it ends the pod stream. A leaf module like its sibling.
import { Schema } from "effect";
import { Route } from "effect/ui";

export const MachineRoute = Route.make("/machines/:name", {
  params: { name: Schema.String },
});
