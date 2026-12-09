import { Cause, Effect, Exit, Schema } from "effect";

import { GitHubError } from "../errors.ts";

export const Item = Schema.Struct({
  number: Schema.Int,
  title: Schema.String,
});
export type Item = typeof Item.Type;

export const itemsBody = (numbers: readonly number[]): string =>
  JSON.stringify(
    numbers.map((number) => ({ number, title: `issue ${number}` }))
  );

export const itemBody = (number: number): string =>
  JSON.stringify({ number, title: `issue ${number}` });

export const firstError = <A>(
  effect: Effect.Effect<A, GitHubError>
): Effect.Effect<GitHubError> =>
  Effect.flatMap(Effect.exit(effect), (result) => {
    if (Exit.isSuccess(result)) {
      return Effect.die(new Error("expected a failure"));
    }
    const error = Cause.squash(result.cause);
    if (error instanceof GitHubError) {
      return Effect.succeed(error);
    }
    return Effect.die(new Error("expected a typed GitHubError"));
  });
