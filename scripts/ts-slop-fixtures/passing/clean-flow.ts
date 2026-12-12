// The clean counterpart to no-throw and no-try-catch: typed failure
// through the Effect error channel.
import { Effect } from "effect";

export const fail = Effect.fail("typed, not thrown");
