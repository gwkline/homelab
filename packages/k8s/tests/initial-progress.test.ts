// A large snapshot takes as long as it takes, and one that never ends is
// retried whatever it is made of.
import { it } from "@effect/vitest";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { assert } from "vitest";

import { externalSecretSpec } from "../src/kinds/external-secrets.ts";
import { namespaceSpec } from "../src/kinds/namespace.ts";
import type { KindSpec } from "../src/registry.ts";
import { delivered, end, heldWatch, neverEnding } from "./held-watch.ts";
import type { Watched } from "./held-watch.ts";

const kind =
  <A>(spec: KindSpec<A>): Watched =>
  (kubernetes, hooks) =>
    kubernetes.watchKind(spec, hooks);

const identity = (name: string, uid: string) => ({
  creationTimestamp: "2026-01-01T00:00:00Z",
  name,
  namespace: "ns",
  uid,
});

it.effect("updates alone cannot keep a snapshot waiting for ever", () =>
  Effect.gen(function* () {
    yield* neverEnding(yield* heldWatch(kind(namespaceSpec)), (step) => ({
      object: {
        metadata: identity("a", "uid-a"),
        status: { phase: step % 2 === 0 ? "Active" : "Terminating" },
      },
      type: "MODIFIED",
    }));
  })
);

it.effect("a snapshot still growing after a minute is finished", () =>
  Effect.gen(function* () {
    const { published, send, statuses } = yield* heldWatch(kind(namespaceSpec));
    for (let index = 0; index < 720; index += 1) {
      const name = `ns-${index}`;
      yield* send({
        object: {
          metadata: identity(name, name),
          status: { phase: "Active" },
        },
        type: "ADDED",
      });
      if (index % 40 === 39) {
        yield* TestClock.adjust("5 seconds");
      }
    }
    yield* send(end);
    yield* delivered;
    assert.deepEqual(
      published.map((event) =>
        event.type === "SYNC" ? event.values.length : event.type
      ),
      [720]
    );
    assert.notInclude(statuses, "reconnecting");
  })
);

it.effect("an ExternalSecret that repeats without decoding is retried", () =>
  Effect.gen(function* () {
    const broken = { metadata: identity("a", "uid-a"), status: 7 };
    yield* neverEnding(yield* heldWatch(kind(externalSecretSpec)), () => ({
      object: broken,
      type: "ADDED",
    }));
  })
);

for (const [label, spec, status] of [
  ["Namespace", namespaceSpec, undefined],
  ["ExternalSecret", externalSecretSpec, 7],
] as const) {
  for (const type of ["ADDED", "MODIFIED"]) {
    it.effect(`distinct unreadable ${label} ${type} events are retried`, () =>
      Effect.gen(function* () {
        yield* neverEnding(yield* heldWatch(kind<unknown>(spec)), (index) => ({
          object: {
            metadata: identity(`n-${index}`, `uid-${index}`),
            status,
          },
          type,
        }));
      })
    );
  }
}
