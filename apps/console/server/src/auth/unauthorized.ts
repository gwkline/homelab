// The typed refusal every unauthenticated caller receives: rpcs that
// demand a caller fail with this instead of guessing. Its own module
// so no file owns two classes.
import { Schema } from "effect";

export class Unauthorized extends Schema.TaggedError<Unauthorized>()(
  "Unauthorized",
  { reason: Schema.String }
) {}
