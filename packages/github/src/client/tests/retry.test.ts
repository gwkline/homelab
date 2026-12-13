import { it } from "@effect/vitest";
import { Clock, Effect } from "effect";
import { assert } from "vitest";

import { GitHub } from "../github.ts";
import { startFakeGitHub } from "./fake-server.ts";
import { Item, firstError, itemBody } from "./helpers.ts";
import { session } from "./session.ts";

const fast = {
  GITHUB_BACKOFF_MS: "1",
  GITHUB_MAX_WAIT_MS: "5",
};

it.live("5xx retries with capped exponential backoff then succeeds", () =>
  Effect.gen(function* () {
    const api = yield* startFakeGitHub();
    api.answers.push(
      { body: "{}", status: 502 },
      { body: "{}", status: 502 },
      { body: itemBody(7), status: 200 }
    );
    const github = yield* Effect.provide(GitHub, session(api.port, fast));
    const result = yield* github.request(
      { method: "GET", path: "/repos/o/r/issues/7" },
      Item
    );
    assert.deepEqual(result.body?.number, 7);
    assert.deepEqual(api.requests.length, 3);
    yield* api.close;
  })
);

it.live("an exhausted server failure surfaces as a server error", () =>
  Effect.gen(function* () {
    const api = yield* startFakeGitHub();
    api.answers.push({ body: "{}", status: 503 });
    const github = yield* Effect.provide(
      GitHub,
      session(api.port, { ...fast, GITHUB_MAX_RETRIES: "2" })
    );
    const error = yield* firstError(
      github.request({ method: "GET", path: "/repos/o/r/issues" }, Item)
    );
    assert.deepEqual(error.kind, "server");
    assert.deepEqual(error.status, 503);
    assert.deepEqual(api.requests.length, 3);
    yield* api.close;
  })
);

it.live("a primary rate limit retries after the reset hint", () =>
  Effect.gen(function* () {
    const api = yield* startFakeGitHub();
    api.answers.push(
      {
        body: '{"message":"API rate limit exceeded"}',
        headers: {
          "x-ratelimit-remaining": "0",
          "x-ratelimit-reset": "1",
        },
        status: 403,
      },
      { body: itemBody(1), status: 200 }
    );
    const github = yield* Effect.provide(GitHub, session(api.port, fast));
    const result = yield* github.request(
      { method: "GET", path: "/repos/o/r/issues" },
      Item
    );
    assert.deepEqual(result.body?.number, 1);
    assert.deepEqual(api.requests.length, 2);
    yield* api.close;
  })
);

it.live("429 Retry-After waits the requested seconds then succeeds", () =>
  Effect.gen(function* () {
    const api = yield* startFakeGitHub();
    api.answers.push(
      {
        body: '{"message":"slow down"}',
        headers: { "retry-after": "1" },
        status: 429,
      },
      { body: itemBody(1), status: 200 }
    );
    const github = yield* Effect.provide(
      GitHub,
      session(api.port, {
        GITHUB_BACKOFF_MS: "1",
        GITHUB_MAX_WAIT_MS: "10000",
      })
    );
    const started = yield* Clock.currentTimeMillis;
    const result = yield* github.request(
      { method: "GET", path: "/repos/o/r/issues" },
      Item
    );
    const elapsed = (yield* Clock.currentTimeMillis) - started;
    assert.deepEqual(result.status, 200);
    assert.deepEqual(api.requests.length, 2);
    assert.isAtLeast(elapsed, 900);
    yield* api.close;
  })
);

it.live("an exhausted rate limit surfaces as a rate-limit error", () =>
  Effect.gen(function* () {
    const api = yield* startFakeGitHub();
    api.answers.push({
      body: '{"message":"API rate limit exceeded"}',
      headers: { "retry-after": "0" },
      status: 429,
    });
    const github = yield* Effect.provide(
      GitHub,
      session(api.port, { ...fast, GITHUB_MAX_RETRIES: "2" })
    );
    const error = yield* firstError(
      github.request({ method: "GET", path: "/repos/o/r/issues" }, Item)
    );
    assert.deepEqual(error.kind, "rate-limit");
    assert.deepEqual(api.requests.length, 3);
    yield* api.close;
  })
);

it.live("network failures retry and then surface as a network error", () =>
  Effect.gen(function* () {
    const api = yield* startFakeGitHub();
    const { port } = api;
    yield* api.close;
    const github = yield* Effect.provide(
      GitHub,
      session(port, { ...fast, GITHUB_MAX_RETRIES: "1" })
    );
    const error = yield* firstError(
      github.request({ method: "GET", path: "/repos/o/r/issues" }, Item)
    );
    assert.deepEqual(error.kind, "network");
    assert.deepEqual(error.status, 0);
  })
);
