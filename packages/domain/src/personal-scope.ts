import { Effect } from "effect";

// Personal sources are closed until a dedicated adapter proves its scope.
export type PersonalScope = "manual";

export const admitPersonalSource = (input: unknown): PersonalScope | null =>
  input === "manual" ? "manual" : null;

export const withPersonalSource = <A, E>(
  input: unknown,
  fetchPersonal: () => Effect.Effect<A, E>
): Effect.Effect<A | null> =>
  admitPersonalSource(input) === null
    ? Effect.succeed(null)
    : Effect.orElseSucceed(fetchPersonal(), () => null);
