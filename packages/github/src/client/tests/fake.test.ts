import { it } from "@effect/vitest";
import { Effect } from "effect";
import { assert } from "vitest";

import { GitHubFake } from "../fake.ts";
import { GitHub } from "../github.ts";
import { Item, firstError } from "./helpers.ts";

const item = (number: number) => ({
  number,
  title: `issue ${number}`,
});

it.live("the fake decodes an answer and carries its ETag", () =>
  Effect.gen(function* () {
    const github = yield* Effect.provide(
      GitHub,
      GitHubFake(() =>
        Effect.succeed({
          body: item(7),
          etag: '"seven"',
          status: 200,
        })
      )
    );
    const result = yield* github.request(
      { method: "GET", path: "/repos/o/r/issues/7" },
      Item
    );
    assert.deepEqual(result.body?.number, 7);
    assert.deepEqual(result.etag, '"seven"');
    yield* Effect.void;
  })
);

it.live("the fake follows a listing's next link", () =>
  Effect.gen(function* () {
    const github = yield* Effect.provide(
      GitHub,
      GitHubFake((request) => {
        const page = new URL(request.path, "http://fake").searchParams.get(
          "page"
        );
        if (page === "2") {
          return Effect.succeed({ body: [item(2)], status: 200 });
        }
        return Effect.succeed({
          body: [item(1)],
          headers: {
            link: '<http://fake/repos/o/r/issues?page=2>; rel="next"',
          },
          status: 200,
        });
      })
    );
    const result = yield* github.list(
      { method: "GET", path: "/repos/o/r/issues" },
      Item
    );
    assert.deepEqual(
      result.items.map((entry) => entry.number),
      [1, 2]
    );
    assert.deepEqual(result.pages, 2);
    yield* Effect.void;
  })
);

it.live("the fake answers 304 without a body", () =>
  Effect.gen(function* () {
    const github = yield* Effect.provide(
      GitHub,
      GitHubFake(() => Effect.succeed({ etag: '"cached"', status: 304 }))
    );
    const result = yield* github.request(
      { method: "GET", path: "/repos/o/r/issues" },
      Item
    );
    assert.isTrue(result.notModified);
    assert.isNull(result.body);
    yield* Effect.void;
  })
);

it.live("the fake surfaces a scripted status as its typed kind", () =>
  Effect.gen(function* () {
    const github = yield* Effect.provide(
      GitHub,
      GitHubFake(() => Effect.succeed({ status: 500 }))
    );
    const error = yield* firstError(
      github.request({ method: "GET", path: "/repos/o/r/issues" }, Item)
    );
    assert.deepEqual(error.kind, "server");
    assert.deepEqual(error.status, 500);
    yield* Effect.void;
  })
);
