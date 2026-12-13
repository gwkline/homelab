// The clean counterpart to no-suppression and no-console: the Logger
// service, and no type errors to suppress.
import { Effect } from "effect";

export const note = Effect.log("through the logger");
