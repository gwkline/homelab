// The clean counterpart to no-process-env: configuration through
// Config.
import { Config, Effect } from "effect";

export const setting = Effect.orDie(Config.String("HOME"));
