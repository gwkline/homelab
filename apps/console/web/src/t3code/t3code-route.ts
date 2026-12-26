import { Schema } from "effect";
import { Route } from "effect/ui";

export const T3CodeRoute = Route.make("/t3code", {
  search: { state: Schema.optional(Schema.String) },
});
