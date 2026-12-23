import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { Console, Data, Effect } from "effect";

export const isReportMain = (url: string) =>
  process.argv[1] !== undefined &&
  pathToFileURL(realpathSync(process.argv[1])).href === url;

export const runReportCommand = <A, E>(
  parse: (argv: string[]) => A | undefined,
  run: (args: A) => Effect.Effect<void, E>,
  usage: string,
  unavailable: Effect.Effect<void>
) =>
  Effect.runPromise(
    Effect.try({
      catch: () => 2,
      try: () => parse(process.argv.slice(2)),
    }).pipe(
      Effect.matchEffect({
        onFailure: () =>
          Console.error(`usage: ${usage}\nerror: invalid arguments`).pipe(
            Effect.as(2)
          ),
        onSuccess: (args) =>
          args === undefined
            ? Console.log(`usage: ${usage}`).pipe(Effect.as(0))
            : run(args).pipe(
                Effect.matchEffect({
                  onFailure: () => unavailable.pipe(Effect.as(1)),
                  onSuccess: () => Effect.succeed(0),
                })
              ),
      })
    )
  );

export class ReportUnavailable extends Data.TaggedError("ReportUnavailable") {}
