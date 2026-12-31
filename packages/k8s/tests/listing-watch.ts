import { Effect, Schema } from "effect";
import { TestClock } from "effect/testing";

import { delivered } from "./held-watch.ts";
import { relisting } from "./relisting-watch.ts";
import type { KINDS } from "./watched-kinds.ts";

export const Lists = Schema.Literals(["empty", "populated", "retained"]);

// A watch whose current list is empty or not, over confirmed rows or not.
export const listingOf =
  <Row>(
    watched: (typeof KINDS)[number][1],
    rows: (slots: readonly number[]) => Row[]
  ) =>
  (lists: typeof Lists.Type) =>
    Effect.gen(function* () {
      const held = lists === "populated" ? [0, 1] : [];
      const watch = yield* relisting(watched, "ignores", [
        ...(lists === "retained" ? [rows([0, 1])] : []),
        rows(held),
      ]);
      if (lists === "retained") {
        yield* watch.send({
          object: { metadata: { resourceVersion: "2" } },
          type: "BOOKMARK",
        });
        yield* watch.close;
        yield* TestClock.adjust("2 seconds");
      }
      yield* delivered;
      return { before: watch.published.length, held, watch };
    });
