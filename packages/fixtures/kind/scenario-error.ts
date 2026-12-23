import { Schema } from "effect";

export class ScenarioError extends Schema.TaggedError<
  ScenarioError,
  { readonly brand: unique symbol }
>()("ScenarioError", { message: Schema.String }) {}
