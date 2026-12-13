// The clean counterpart to no-any and no-assertion: unknown in, a
// Schema carrying it out.
import { Effect, Schema } from "effect";

export const decode = (value: unknown): Effect.Effect<string, string> =>
  Effect.as(Schema.decodeUnknownEffect(Schema.String)(value), "decoded");
