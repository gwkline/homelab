import assert from "node:assert/strict";
import { test } from "node:test";

import { GitHubFake } from "@homelab/github/client/fake";
import type { FakeGitHubAnswer } from "@homelab/github/client/fake";
import type { GitHubRequest } from "@homelab/github/client/github";
import { Deferred, Effect, FileSystem } from "effect";

import { resolveSmokeToken, runSmokeTest, smokeMain } from "../smoke-test.ts";

const input = { issue: "42", repo: "example/project" };

const fixture = (
  answers: readonly FakeGitHubAnswer[],
  duringCreate = Effect.void
) => {
  const remaining = [...answers];
  const calls: GitHubRequest[] = [];
  const api = GitHubFake((request) =>
    Effect.sync(() => {
      calls.push(request);
      const next = remaining.shift();
      assert.ok(next, "unexpected request");
      return next;
    }).pipe(
      Effect.tap(() => (request.method === "POST" ? duringCreate : Effect.void))
    )
  );
  return {
    calls,
    run: (signal?: AbortSignal) =>
      Effect.runPromise(runSmokeTest(input).pipe(Effect.provide(api)), {
        signal,
      }),
  };
};

const ready = [
  { body: { number: 42 }, status: 200 },
  { body: { default_branch: "release/stable" }, status: 200 },
  { body: { object: { sha: "base-sha" } }, status: 200 },
  { status: 201 },
];

test("reads the issue and base, creates and deletes a branch, and requires a 404", async () => {
  const { calls, run } = fixture([...ready, { status: 204 }, { status: 404 }]);
  await run();
  assert.deepEqual(
    calls.map(({ method }) => method),
    ["GET", "GET", "GET", "POST", "DELETE", "GET"]
  );
  assert.equal(calls[0]?.path, "/repos/example/project/issues/42");
  assert.equal(
    calls[2]?.path,
    "/repos/example/project/git/ref/heads/release/stable"
  );
  const body = calls[3]?.body;
  assert.ok(
    body &&
      typeof body === "object" &&
      "ref" in body &&
      typeof body.ref === "string"
  );
  assert.match(body.ref, /^refs\/heads\/factory\/app-smoke-\d+$/u);
  assert.deepEqual(body, { ref: body.ref, sha: "base-sha" });
  assert.equal(calls[4]?.path, `/repos/example/project/git/${body.ref}`);
  assert.equal(
    calls[5]?.path,
    `/repos/example/project/git/${body.ref.replace("refs/", "ref/")}`
  );
});

test("invalid input fails before resolving credentials; a different issue is not written to", async () => {
  await assert.rejects(Effect.runPromise(smokeMain([], {})), /usage:/u);
  const { calls, run } = fixture([{ body: { number: 43 }, status: 200 }]);
  await assert.rejects(run(), /returned #43, expected #42/u);
  assert.equal(calls.length, 1);
});

test("retries deletion in the finalizer when the explicit delete fails", async () => {
  const { calls, run } = fixture([...ready, { status: 403 }, { status: 204 }]);
  await assert.rejects(run(), /HTTP 403/u);
  assert.deepEqual(calls.at(-1), calls.at(-2));
});

test("cleans up when interrupted while branch creation is in flight", async () => {
  const postStarted = Effect.runSync(Deferred.make<null>());
  const postFinished = Effect.runSync(Deferred.make<null>());
  const abort = new AbortController();
  const { calls, run } = fixture(
    [...ready, { status: 204 }],
    Deferred.succeed(postStarted, null).pipe(
      Effect.andThen(Deferred.await(postFinished)),
      Effect.asVoid
    )
  );
  const result = run(abort.signal);
  await Effect.runPromise(Deferred.await(postStarted));
  abort.abort();
  Effect.runSync(Deferred.succeed(postFinished, null));
  await assert.rejects(result, /interrupt/u);
  assert.deepEqual(
    calls.map(({ method }) => method),
    ["GET", "GET", "GET", "POST", "DELETE"]
  );
});

test("a verification error other than not-found is not a pass", async () => {
  const { run } = fixture([...ready, { status: 204 }, { status: 403 }]);
  await assert.rejects(run(), /HTTP 403/u);
});

test("prefers the environment token, trims a file token, and rejects an empty file", async () => {
  let content = "  fixture-token\r\n";
  const fs = FileSystem.layerNoop({
    readFileString: () => Effect.sync(() => content),
  });
  const read = (env: NodeJS.ProcessEnv) =>
    Effect.runPromise(resolveSmokeToken(env).pipe(Effect.provide(fs)));
  assert.equal(
    await read({ GH_TOKEN: "env-token", GH_TOKEN_FILE: "fixture" }),
    "env-token"
  );
  assert.equal(await read({ GH_TOKEN_FILE: "fixture" }), "fixture-token");
  content = " \n";
  await assert.rejects(
    read({ GH_TOKEN_FILE: "fixture" }),
    /GH_TOKEN_FILE is empty/u
  );
});
