import { Effect, Schema } from "effect";

export class PerfError extends Schema.TaggedError<PerfError>()("PerfError", {
  message: Schema.String,
}) {}

export const failPerf = (message: string) =>
  Effect.fail(new PerfError({ message }));

export const tryPerfPromise = <A>(run: () => Promise<A>) =>
  Effect.tryPromise({
    catch: (cause) =>
      new PerfError({
        message: cause instanceof Error ? cause.message : String(cause),
      }),
    try: run,
  });
