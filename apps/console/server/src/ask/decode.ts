import { Schema } from "effect";

export const ModelReply = Schema.Struct({
  answer: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4000)),
  citations: Schema.Array(Schema.String).check(Schema.isMaxLength(8)),
  proposal: Schema.NullOr(Schema.String),
});
export type ModelReply = typeof ModelReply.Type;
