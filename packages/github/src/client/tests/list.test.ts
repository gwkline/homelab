import { it } from "@effect/vitest";
import { Effect } from "effect";
import { assert } from "vitest";

import { GitHub } from "../github.ts";
import { startFakeGitHub } from "./fake-server.ts";
import { Item, itemBody, itemsBody } from "./helpers.ts";
import { session } from "./session.ts";

const link = (port: number, page: number): string =>
  `<http://127.0.0.1:${port}/repos/o/r/issues?page=${page}>; rel="next"`;

it.live("pagination follows Link rel=next and aggregates every page", () =>
  Effect.gen(function* () {
    const api = yield* startFakeGitHub();
    api.answers.push(
      {
        body: itemsBody([1, 2]),
        headers: { etag: '"page-1"', link: link(api.port, 2) },
        status: 200,
      },
      {
        body: itemsBody([3]),
        headers: { etag: '"page-2"' },
        status: 200,
      }
    );
    const github = yield* Effect.provide(GitHub, session(api.port));
    const result = yield* github.list(
      {
        method: "GET",
        path: "/repos/o/r/issues",
        query: { per_page: "100", state: "open" },
      },
      Item
    );
    assert.deepEqual(
      result.items.map((item) => item.number),
      [1, 2, 3]
    );
    assert.deepEqual(result.pages, 2);
    assert.deepEqual(result.etag, '"page-1"');
    assert.deepEqual(api.requests.length, 2);
    const [first] = api.requests;
    assert.ok(first);
    const url = new URL(first.url, "http://fake");
    assert.deepEqual(url.searchParams.get("state"), "open");
    assert.deepEqual(url.searchParams.get("per_page"), "100");
    yield* api.close;
  })
);

it.live("the listing carries a since cursor when one is given", () =>
  Effect.gen(function* () {
    const api = yield* startFakeGitHub();
    api.answers.push({ body: itemsBody([1]), status: 200 });
    const github = yield* Effect.provide(GitHub, session(api.port));
    yield* github.list(
      {
        method: "GET",
        path: "/repos/o/r/issues",
        query: { since: "2026-09-01T00:00:00Z", state: "open" },
      },
      Item
    );
    const url = new URL(api.requests[0]?.url ?? "", "http://fake");
    assert.deepEqual(url.searchParams.get("since"), "2026-09-01T00:00:00Z");
    yield* api.close;
  })
);

it.live("pagination stops at the cap instead of walking forever", () =>
  Effect.gen(function* () {
    const api = yield* startFakeGitHub();
    for (let page = 1; page <= 12; page += 1) {
      api.answers.push({
        body: itemsBody([page]),
        headers: { link: link(api.port, page + 1) },
        status: 200,
      });
    }
    const github = yield* Effect.provide(GitHub, session(api.port));
    const result = yield* github.list(
      { method: "GET", path: "/repos/o/r/issues" },
      Item
    );
    assert.deepEqual(result.pages, 10);
    assert.deepEqual(api.requests.length, 10);
    yield* api.close;
  })
);

it.live("a conditional request caches the ETag and a 304 short-circuits", () =>
  Effect.gen(function* () {
    const api = yield* startFakeGitHub();
    api.answers.push(
      {
        body: itemBody(1),
        headers: { etag: '"list"' },
        status: 200,
      },
      { status: 304 }
    );
    const github = yield* Effect.provide(GitHub, session(api.port));
    const first = yield* github.request(
      { method: "GET", path: "/repos/o/r/issues" },
      Item
    );
    assert.isFalse(first.notModified);
    assert.deepEqual(first.etag, '"list"');
    const second = yield* github.request(
      { method: "GET", path: "/repos/o/r/issues" },
      Item
    );
    assert.isTrue(second.notModified);
    assert.isNull(second.body);
    assert.deepEqual(api.requests[1]?.headers["if-none-match"], '"list"');
    yield* api.close;
  })
);

it.live("a not-modified listing returns no items and no pages", () =>
  Effect.gen(function* () {
    const api = yield* startFakeGitHub();
    api.answers.push(
      {
        body: itemsBody([1]),
        headers: { etag: '"list"' },
        status: 200,
      },
      { status: 304 }
    );
    const github = yield* Effect.provide(GitHub, session(api.port));
    const first = yield* github.list(
      { method: "GET", path: "/repos/o/r/issues" },
      Item
    );
    assert.deepEqual(first.items.length, 1);
    const second = yield* github.list(
      { method: "GET", path: "/repos/o/r/issues" },
      Item
    );
    assert.isTrue(second.notModified);
    assert.deepEqual(second.items, []);
    assert.deepEqual(second.pages, 0);
    assert.deepEqual(second.etag, '"list"');
    yield* api.close;
  })
);

it.live("a pagination link to another origin is refused", () =>
  Effect.gen(function* () {
    const api = yield* startFakeGitHub();
    api.answers.push({
      body: itemsBody([1]),
      headers: {
        link: '<http://evil.example/repos/o/r/issues?page=2>; rel="next"',
      },
      status: 200,
    });
    const github = yield* Effect.provide(GitHub, session(api.port));
    const error = yield* Effect.flip(
      github.list({ method: "GET", path: "/repos/o/r/issues" }, Item)
    );
    assert.deepEqual(error.kind, "http");
    assert.deepEqual(api.requests.length, 1);
    yield* api.close;
  })
);
