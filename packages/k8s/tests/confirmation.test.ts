// The rule for what confirms a list, against every shape of line.
import { it } from "@effect/vitest";
import { Effect, Option, Schema } from "effect";
import { assert } from "vitest";

import { confirms } from "../src/confirmation.ts";
import { eventFor } from "../src/watch-event.ts";
import {
  clusterScoped,
  lineOf,
  named,
  Shape,
  vouches,
} from "./confirmation-shapes.ts";

const FIELDS = Shape.fields.name.literals;

// Every shape, not a sample of them.
const SHAPES = Shape.fields.type.literals.flatMap((type) =>
  FIELDS.flatMap((name) =>
    FIELDS.flatMap((namespace) =>
      FIELDS.flatMap((uid) =>
        FIELDS.flatMap((version) =>
          ([0, 2] as const).map((slot): Shape => ({
            name,
            namespace,
            slot,
            type,
            uid,
            version,
          }))
        )
      )
    )
  )
);

const lineJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

it.effect.each([
  ["namespaced", "pods", []],
  ["namespaced", "pods", [0, 1]],
  ["cluster-scoped", "nodes", []],
  ["cluster-scoped", "nodes", [0, 1]],
] as const)(
  "the rule holds for every %s line, as %s over %j",
  ([, label, held]) =>
    Effect.gen(function* () {
      const listed = held.map((slot) => named(label, slot));
      for (const shape of SHAPES) {
        const item = yield* eventFor(
          lineJson(lineOf(shape, {}, label)),
          Effect.succeed
        ).pipe(Effect.option);
        assert.strictEqual(
          Option.isSome(item) &&
            confirms(item.value, listed, clusterScoped.has(label)),
          // The end marker is not a line of the plain watch.
          shape.type !== "END" && vouches(shape, label, held),
          lineJson(shape)
        );
      }
    })
);
