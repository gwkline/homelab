import { Config } from "effect";

export const operatorActors = Config.String("CONSOLE_ACTION_ACTORS").pipe(
  Config.withDefault(""),
  Config.map(
    (configured) => new Set(configured.split(/[\s,]+/u).filter(Boolean))
  )
);
