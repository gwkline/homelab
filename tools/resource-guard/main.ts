import { Effect } from "effect";

import { guard } from "./guard.ts";
import { isMain, launchArguments, runMain } from "./runtime.ts";

if (isMain(import.meta.url)) {
  void runMain(
    Effect.succeed(launchArguments()).pipe(
      Effect.flatMap(({ args, env }) => guard(args, env))
    )
  );
}
