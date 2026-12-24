// oxlint-disable promise/prefer-await-to-callbacks -- Effect combinators
import { NodeRuntime } from "@effect/platform-node";
import { Console, Effect } from "effect";

import { smokeMain } from "./smoke-test.ts";

NodeRuntime.runMain(
  smokeMain(process.argv.slice(2), process.env).pipe(
    Effect.tapError((error) => Console.error(`[smoke] FAIL: ${error.message}`))
  ),
  { disableErrorReporting: true }
);
