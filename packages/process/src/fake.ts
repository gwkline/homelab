import { Effect, Layer } from "effect";

import type { CommandResult, CommandSpec } from "./command.ts";
import { processError } from "./errors.ts";
import { Process } from "./process.ts";

// A scripted boundary for tests and fixture boots. Mutating arrays keep the
// fake synchronous and obvious; callers push answers and read back the
// invocations the code under test made.
export interface ProcessScript {
  readonly calls: CommandSpec[];
  readonly results: CommandResult[];
}

export const makeProcessScript = (): ProcessScript => ({
  calls: [],
  results: [],
});

export const makeProcessFake = (script: ProcessScript): Layer.Layer<Process> =>
  Layer.succeed(Process)(
    Process.of({
      run: (spec) => {
        script.calls.push(spec);
        const next = script.results.shift();
        return next === undefined
          ? Effect.fail(
              processError("spawn", "fixture: no scripted result remains")
            )
          : Effect.succeed(next);
      },
    })
  );

// The default fake for consumers that only need the service present: every
// command succeeds with no output.
export const ProcessFake: Layer.Layer<Process> = Layer.succeed(Process)(
  Process.of({
    run: (spec) =>
      Effect.succeed({
        command: spec.command,
        exitCode: 0,
        stderr: "",
        stdout: "",
      }),
  })
);

// The degraded boundary: no child can be started, so a caller's error path
// can be exercised without a broken deployment.
export const ProcessDown: Layer.Layer<Process> = Layer.succeed(Process)(
  Process.of({
    run: () =>
      Effect.fail(processError("spawn", "fixture: process runner unavailable")),
  })
);
