import { it } from "@effect/vitest";
import { Effect } from "effect";
import { assert } from "vitest";

import { GitHub } from "../github.ts";
import { startFakeGitHub } from "./fake-server.ts";
import { Item, firstError, itemBody } from "./helpers.ts";
import { session } from "./session.ts";

it.live("a request carries the bearer token and the API headers", () =>
  Effect.gen(function* () {
    const api = yield* startFakeGitHub();
    api.answers.push({ body: itemBody(7), status: 200 });
    const github = yield* Effect.provide(GitHub, session(api.port));
    const result = yield* github.request(
      { method: "GET", path: "/repos/o/r/issues/7" },
      Item
    );
    assert.deepEqual(result.body?.number, 7);
    const [request] = api.requests;
    assert.ok(request);
    assert.deepEqual(request.headers.authorization, "Bearer test-token");
    assert.deepEqual(request.headers["x-github-api-version"], "2022-11-28");
    yield* api.close;
  })
);

it.live("a write posts JSON and needs no response body", () =>
  Effect.gen(function* () {
    const api = yield* startFakeGitHub();
    api.answers.push({ body: "[]", status: 200 });
    const github = yield* Effect.provide(GitHub, session(api.port));
    const result = yield* github.requestVoid({
      body: { labels: ["factory/queued"] },
      method: "POST",
      path: "/repos/o/r/issues/5/labels",
    });
    assert.deepEqual(result.status, 200);
    const [request] = api.requests;
    assert.ok(request);
    assert.deepEqual(request.headers["content-type"], "application/json");
    assert.include(request.body, '"factory/queued"');
    assert.include(request.body, '"labels"');
    yield* api.close;
  })
);

it.live("a client error throws immediately without a retry", () =>
  Effect.gen(function* () {
    const api = yield* startFakeGitHub();
    api.answers.push({ body: '{"message":"Not Found"}', status: 404 });
    const github = yield* Effect.provide(GitHub, session(api.port));
    const error = yield* firstError(
      github.request({ method: "GET", path: "/repos/o/r/issues/9" }, Item)
    );
    assert.deepEqual(error.kind, "http");
    assert.deepEqual(error.status, 404);
    assert.deepEqual(api.requests.length, 1);
    yield* api.close;
  })
);

it.live("a rejected token is an auth failure, not a retry", () =>
  Effect.gen(function* () {
    const api = yield* startFakeGitHub();
    api.answers.push({ body: '{"message":"Bad credentials"}', status: 401 });
    const github = yield* Effect.provide(GitHub, session(api.port));
    const error = yield* firstError(
      github.request({ method: "GET", path: "/repos/o/r/issues" }, Item)
    );
    assert.deepEqual(error.kind, "auth");
    assert.deepEqual(error.status, 401);
    assert.deepEqual(api.requests.length, 1);
    yield* api.close;
  })
);

it.live("a malformed answer is a decode failure and only that", () =>
  Effect.gen(function* () {
    const api = yield* startFakeGitHub();
    api.answers.push({ body: '{"not":"a page"}', status: 200 });
    const github = yield* Effect.provide(GitHub, session(api.port));
    const error = yield* firstError(
      github.request({ method: "GET", path: "/repos/o/r/issues" }, Item)
    );
    assert.deepEqual(error.kind, "decode");
    assert.deepEqual(api.requests.length, 1);
    yield* api.close;
  })
);

it.live("error messages never carry the token, URLs, or bodies", () =>
  Effect.gen(function* () {
    const api = yield* startFakeGitHub();
    api.answers.push({
      body: '{"message":"secret payload leak"}',
      status: 422,
    });
    const github = yield* Effect.provide(GitHub, session(api.port));
    const error = yield* firstError(
      github.request({ method: "GET", path: "/repos/o/r/issues" }, Item)
    );
    assert.deepEqual(error.message, "GitHub API request failed (HTTP 422)");
    assert.notInclude(error.message, "secret");
    assert.notInclude(error.message, "test-token");
    yield* api.close;
  })
);
