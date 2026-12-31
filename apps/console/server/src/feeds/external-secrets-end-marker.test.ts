import { it } from "@effect/vitest";
import { Effect, Stream } from "effect";
import { assert } from "vitest";

import {
  endOfInitial,
  fakeApi,
  feedFor,
  healthy,
  unversioned,
} from "./external-secrets-fixture.ts";

const failed = {
  object: {
    metadata: { ...healthy.object.metadata, resourceVersion: "3" },
    status: { conditions: [{ status: "False", type: "Ready" }] },
  },
  type: "MODIFIED",
};

it.live("a blank end marker does not clear a confirmed failure", () =>
  Effect.gen(function* () {
    const api = yield* fakeApi({
      lines: [failed, endOfInitial],
      relisted: [],
      rewatched: [unversioned({ resourceVersion: " \t" })],
    });
    const changes = yield* feedFor(api.port);
    let confirmed = false;
    const readings: (readonly [string, number])[] = [];
    yield* changes.pipe(
      Stream.runForEach(({ rows, status }) =>
        Effect.sync(() => {
          if (confirmed) {
            readings.push([status, rows.length]);
          } else if (status === "live") {
            confirmed = true;
            api.watches[0]?.end();
            api.plains[0]?.end();
          }
        })
      ),
      Effect.timeoutOption("500 millis")
    );
    assert.isAtLeast(api.watches.length, 2);
    assert.deepEqual(
      readings.filter(([, rows]) => rows !== 1),
      []
    );
    assert.notInclude(
      readings.map(([status]) => status),
      "live"
    );
  })
);

it.live("a blank end marker alone never makes the feed live", () =>
  Effect.gen(function* () {
    const api = yield* fakeApi({
      lines: [unversioned({ resourceVersion: " \t" })],
    });
    const changes = yield* feedFor(api.port);
    const seen: string[] = [];
    yield* changes.pipe(
      Stream.runForEach(({ status }) =>
        Effect.sync(() => {
          seen.push(status);
        })
      ),
      Effect.timeoutOption("300 millis")
    );
    assert.strictEqual(seen.at(-1), "unconfirmed");
    assert.notInclude(seen, "live");
  })
);
