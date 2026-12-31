import { it } from "@effect/vitest";
import { Effect, Stream } from "effect";
import { assert } from "vitest";

import {
  bookmark,
  encodeJson,
  endOfInitial,
  expired,
  fakeApi,
  feedFor,
  healthy,
  unversioned,
} from "./external-secrets-fixture.ts";
import type { Answer } from "./external-secrets-fixture.ts";

const failed = {
  object: {
    ...healthy.object,
    status: { conditions: [{ status: "False", type: "Ready" }] },
  },
  type: "MODIFIED",
};
// The clock never advances under it.effect, so nothing that waits on a timer
// can be what makes this live.
it.effect(
  "a quiet healthy watch is live at the end of its initial events",
  () =>
    Effect.gen(function* () {
      const api = yield* fakeApi({ lines: [healthy, endOfInitial] });
      const changes = yield* feedFor(api.port);
      const live = yield* changes.pipe(
        Stream.filter(({ status }) => status === "live"),
        Stream.runHead,
        Effect.flatMap(Effect.fromOption)
      );
      assert.deepEqual(
        live.rows.map((row) => row.name),
        ["healthy"]
      );
      const query = new URL(api.urls[0] ?? "", "http://fixture").searchParams;
      assert.equal(query.get("sendInitialEvents"), "true");
      assert.equal(query.get("allowWatchBookmarks"), "true");
      assert.equal(query.get("resourceVersionMatch"), "NotOlderThan");
    })
);

const nameless = { object: { metadata: { uid: "u" } }, type: "ADDED" };
const folds = [
  ["holds every change sent before the end", [healthy, failed], "failed"],
  ["holds one row for a nameless object", [nameless, nameless], "unknown"],
] as const;

for (const [how, lines, condition] of folds) {
  it.live(`the first live reading ${how}`, () =>
    Effect.gen(function* () {
      const api = yield* fakeApi({ lines: [...lines, endOfInitial] });
      const changes = yield* feedFor(api.port);
      const live = yield* changes.pipe(
        Stream.filter(({ status }) => status === "live"),
        Stream.runHead,
        Effect.flatMap(Effect.fromOption)
      );
      assert.deepEqual(
        live.rows.map((row) => row.condition),
        [condition]
      );
    })
  );
}

it.live("a watch that expires at 780 ms is never live", () =>
  Effect.gen(function* () {
    const api = yield* fakeApi({ lines: [healthy] });
    const changes = yield* feedFor(api.port);
    const seen: string[] = [];
    yield* Effect.forkScoped(
      Stream.runForEach(changes, ({ status }) =>
        Effect.sync(() => {
          seen.push(status);
        })
      )
    );
    yield* Effect.sleep("780 millis");
    api.watches[0]?.end(`${encodeJson(expired)}\n`);
    yield* Effect.promise(() => api.retried);
    assert.notInclude(seen, "live");
  })
);

// Each way a server can refuse or disregard WatchList.
const unsupported: readonly (readonly [string, Answer, string])[] = [
  ["answers 400", { lines: [], status: 400 }, "reconnecting"],
  ["answers 403", { lines: [], status: 403 }, "permission-denied"],
  ["answers 410", { lines: [], status: 410 }, "reconnecting"],
  ["answers 422", { lines: [], status: 422 }, "reconnecting"],
  ["sends an error line", { lines: [expired] }, "reconnecting"],
  ["closes early", { ends: true, lines: [healthy] }, "reconnecting"],
  [
    "ends the initial events without a resourceVersion",
    { lines: [healthy, unversioned({}), failed] },
    "reconnecting",
  ],
  [
    "ends the initial events with an empty resourceVersion",
    { lines: [unversioned({ resourceVersion: "" })] },
    "reconnecting",
  ],
  [
    "changes a failing object's uid during the initial events",
    {
      lines: [
        failed,
        {
          ...healthy,
          object: {
            ...healthy.object,
            metadata: { ...healthy.object.metadata, uid: "another" },
          },
          type: "MODIFIED",
        },
        endOfInitial,
      ],
    },
    "reconnecting",
  ],
  [
    "ignores it, then closes",
    { ends: true, lines: [healthy, bookmark({}), failed] },
    "reconnecting",
  ],
];

for (const [how, answer, expected] of unsupported) {
  it.live(`a server that ${how} never makes the feed live`, () =>
    Effect.gen(function* () {
      const api = yield* fakeApi(answer);
      const changes = yield* feedFor(api.port);
      const seen: string[] = [];
      yield* changes.pipe(
        Stream.runForEach(({ rows, status }) =>
          Effect.sync(() => {
            seen.push(status);
            // Only what the list holds: nothing the watch sent is taken.
            assert.isTrue(rows.every((row) => row.name === "healthy"));
          })
        ),
        Effect.timeoutOption("300 millis")
      );
      assert.isAtLeast(api.watches.length, 2);
      assert.notInclude(seen, "live");
      assert.equal(seen.at(-1), expected);
    })
  );
}

it.live(
  "a server that ignores it and stays open is abandoned, never live",
  () =>
    Effect.gen(function* () {
      const api = yield* fakeApi({ lines: [healthy, bookmark({})] });
      const changes = yield* feedFor(api.port);
      const seen: string[] = [];
      yield* Effect.forkScoped(
        Stream.runForEach(changes, ({ status }) =>
          Effect.sync(() => {
            seen.push(status);
          })
        )
      );
      yield* Effect.promise(() => api.retried);
      assert.notInclude(seen, "live");
    }),
  15_000
);

// The list holds one healthy row, whatever the watch then does.
for (const [how, answer, expected] of [
  ["never finishes", { lines: [bookmark({})] }, "reconnecting"],
  ["is refused", { lines: [], status: 403 }, "permission-denied"],
] as const) {
  it.live(`listed rows show, unconfirmed, while the watch ${how}`, () =>
    Effect.gen(function* () {
      const api = yield* fakeApi(answer);
      const changes = yield* feedFor(api.port);
      const shown = yield* changes.pipe(
        Stream.filter(
          ({ rows, status }) => rows.length > 0 && status === expected
        ),
        Stream.runHead,
        Effect.flatMap(Effect.fromOption)
      );
      assert.deepEqual(
        shown.rows.map((row) => row.name),
        ["healthy"]
      );
      assert.isNotNull(shown.lastUpdatedAt);
    })
  );
}

it.live("a nameless item counts as unknown beside the rows it came with", () =>
  Effect.gen(function* () {
    const api = yield* fakeApi({
      lines: [healthy, { object: {}, type: "ADDED" }, endOfInitial],
    });
    const changes = yield* feedFor(api.port);
    const live = yield* changes.pipe(
      Stream.filter(({ status }) => status === "live"),
      Stream.runHead,
      Effect.flatMap(Effect.fromOption)
    );
    assert.deepEqual(
      live.rows.map((row) => row.condition === "unknown"),
      [false, true]
    );
  })
);
