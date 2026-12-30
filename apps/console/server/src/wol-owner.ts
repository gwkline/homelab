import { ActionActor } from "@homelab/api/actions";
import { Config, Context, Effect } from "effect";

export const UniqueActionActor = Context.Reference<boolean>(
  "console/UniqueActionActor",
  { defaultValue: () => false }
);

export const wakeOwner = Config.String("CONSOLE_WOL_OWNER").pipe(
  Config.withDefault("")
);

export const isWakeOwner = Effect.fnUntraced(function* (owner: string) {
  return (yield* UniqueActionActor) && owner === (yield* ActionActor);
});
