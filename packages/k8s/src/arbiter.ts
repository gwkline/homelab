// Which of an attempt's two watches vouches for its rows. Exactly one can.
import { Deferred, Effect } from "effect";

export type Contender = "listing" | "plain";

export const arbiter = Effect.gen(function* () {
  const listingWon = yield* Deferred.make<true>();
  const plainWon = yield* Deferred.make<true>();
  let winner: Contender | undefined;
  return {
    // False if the other watch already has.
    claim: (watch: Contender) =>
      Effect.suspend(() => {
        winner ??= watch;
        return Effect.as(
          Deferred.succeed(winner === "listing" ? listingWon : plainWon, true),
          winner === watch
        );
      }),
    // Completes once the other watch has won, so the loser can be dropped.
    lost: (watch: Contender) =>
      Deferred.await(watch === "listing" ? plainWon : listingWon),
    winner: () => winner,
  };
});
