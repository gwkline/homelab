import { Effect } from "effect";

import { launcher } from "../resource-guard/linux.ts";
import { isMain, launchArguments, runMain } from "../resource-guard/runtime.ts";
import { install, root } from "./installer.ts";

if (isMain(import.meta.url)) {
  const { env } = launchArguments();
  process.umask(0o077);
  void runMain(
    install(root, env, launcher).pipe(
      Effect.map((commands) => {
        process.stdout.write(
          `[work-resource-guard] installed command shims: ${Object.keys(commands).length}\n`
        );
        return 0;
      })
    )
  );
}
