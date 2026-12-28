#!/usr/bin/env node
import { Effect } from "effect";

import { isMainModule, writeOutcome } from "./cli-entry.ts";
import { runFleet } from "./fleet.ts";

if (isMainModule(import.meta.url)) {
  const outcome = runFleet(process.argv.slice(2));
  Effect.runSync(writeOutcome(outcome));
  process.exitCode = outcome.exitCode;
}
