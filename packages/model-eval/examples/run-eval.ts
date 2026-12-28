import { Effect } from "effect";

import { syntheticSuite } from "../src/cases.ts";
import { ModelAdapter } from "../src/contract.ts";
import { runEvalSuite } from "../src/harness.ts";
import { makeSyntheticFake } from "../src/synthetic-fixture.ts";

const adapter = makeSyntheticFake();
// slop: this executable example owns the Effect runtime.
const report = await Effect.runPromise(
  runEvalSuite(syntheticSuite).pipe(
    Effect.provideService(ModelAdapter, adapter)
  )
);
process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
if (report.failed > 0) {
  process.exitCode = 1;
}
