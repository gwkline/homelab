import { Schema } from "effect";
import { Route } from "effect/ui";

export const HermesRoute = Route.make("/hermes", {
  search: { state: Schema.optional(Schema.String) },
});
