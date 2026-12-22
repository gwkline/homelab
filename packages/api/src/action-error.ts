import { Schema } from "effect";

export class ActionError extends Schema.TaggedError<
  ActionError,
  { readonly brand: unique symbol }
>()("ActionError", {
  code: Schema.Literals([
    "audit-unavailable",
    "confirmation-required",
    "conflict",
    "forbidden",
    "not-eligible",
    "unavailable",
    "unknown-outcome",
  ]),
}) {}
