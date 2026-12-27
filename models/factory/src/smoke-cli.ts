import { Effect } from "effect";

import { runWorkerSmoke } from "./smoke.ts";

const args = process.argv.slice(2);

if (args.length !== 1 || args[0] !== "--opt-in") {
  process.stderr.write("Usage: npm run smoke:worker -- --opt-in\n");
  process.exitCode = 1;
} else {
  const report = await Effect.runPromise(runWorkerSmoke(true));
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}
