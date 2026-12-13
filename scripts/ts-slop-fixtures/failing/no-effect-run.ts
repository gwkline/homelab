// rule: no-effect-run
import { Effect } from "effect";

export const drive = Effect.runSync(Effect.succeed(1));
