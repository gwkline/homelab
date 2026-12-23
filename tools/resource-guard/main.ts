import { guard } from "./guard.ts";
import { isMain, launchArguments, runMain } from "./runtime.ts";

if (isMain(import.meta.url)) {
  const { args, env } = launchArguments();
  void runMain(guard(args, env));
}
