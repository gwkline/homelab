import { Schema } from "effect";
import { UiSchema } from "effect/ui";

export const Message = UiSchema.TaggedEnum({
  Edited: { field: Schema.String, value: Schema.String },
  Ran: { command: Schema.Unknown },
});
export type Message = typeof Message.Type;
