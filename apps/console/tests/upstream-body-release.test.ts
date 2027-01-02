// A failed upstream answer must not hold its connection until the garbage
// collector reaches the unread body. The stand-in sends the status and the
// start of a body, then withholds the end, so only the caller can close.
import { once } from "node:events";
import { createServer } from "node:http";
import type { ServerResponse } from "node:http";

import { NodeFileSystem } from "@effect/platform-node";
import { assert, it } from "@effect/vitest";
import { ConfigProvider, Effect, Layer, Redacted, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";

import { kubeTransport } from "../server/src/action-kube-transport.ts";
import { hermesRuns } from "../server/src/hermes-runs.ts";
import { liveEvidenceInputs } from "../server/src/overview-evidence-inputs.ts";
import { send as sendImmich } from "../server/src/photos/immich-upstream.ts";
import { servingAdapter } from "../server/src/training-serving.ts";

const withheld = (status: number) =>
  Effect.gen(function* () {
    let open = 0;
    let seen = 0;
    const server = createServer((_, response) => {
      seen += 1;
      open += 1;
      response.socket?.once("close", () => {
        open -= 1;
      });
      response.writeHead(status, { "content-type": "application/json" });
      response.write('{"withheld":');
    });
    server.listen(0, "127.0.0.1");
    yield* Effect.promise(() => once(server, "listening"));
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        server.closeAllConnections();
        server.close();
      })
    );
    const address = server.address();
    const port = typeof address === "object" ? address?.port : 0;
    const stillOpen = () => open > 0;
    const released = Effect.gen(function* () {
      assert.isAbove(seen, 0, "the upstream was never asked");
      // A release lands within milliseconds; the long wait only keeps a busy
      // runner from reporting a late timer as a leak.
      for (let waited = 0; stillOpen() && waited < 150; waited += 1) {
        yield* Effect.sleep("20 millis");
      }
      assert.strictEqual(open, 0, "the failed answer is still open");
    });
    return { base: `http://127.0.0.1:${port}`, released };
  });

const env = (values: Record<string, string>) =>
  Effect.provideService(
    ConfigProvider.ConfigProvider,
    ConfigProvider.fromEnvRecord(values)
  );

it.live("releases an unhealthy serving health answer", () =>
  Effect.gen(function* () {
    const { base, released } = yield* withheld(503);
    const adapter = servingAdapter(new URL(`${base}/health`));
    assert.isNull(yield* adapter.readHealth);
    yield* released;
  })
);

for (const [status, outcome] of [
  [409, "conflict"],
  [500, "failed"],
] as const) {
  it.live(`releases a ${status} serving switch answer`, () =>
    Effect.gen(function* () {
      const { base, released } = yield* withheld(status);
      const adapter = servingAdapter(new URL(`${base}/health`), {
        token: Redacted.make("test-only-release-token"),
        url: new URL(`${base}/release`),
      });
      assert.strictEqual(
        yield* adapter.switchModel("mock-v1", "mock-v2", "op-1"),
        outcome
      );
      yield* released;
    })
  );
}

// The release controller is not ours: nothing says it has finished the switch
// by the time it sends its headers, so an accepted answer is left to finish.
for (const status of [200, 202]) {
  it.live(`lets a ${status} serving switch answer finish`, () =>
    Effect.gen(function* () {
      let closed = false;
      const answers: ServerResponse[] = [];
      const server = createServer((_, response) => {
        response.socket?.once("close", () => {
          closed = true;
        });
        response.writeHead(status, { "content-type": "application/json" });
        response.write('{"switching":');
        answers.push(response);
      });
      server.listen(0, "127.0.0.1");
      yield* Effect.promise(() => once(server, "listening"));
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          server.closeAllConnections();
          server.close();
        })
      );
      const address = server.address();
      const port = typeof address === "object" ? address?.port : 0;
      const base = `http://127.0.0.1:${port}`;
      const adapter = servingAdapter(new URL(`${base}/health`), {
        token: Redacted.make("test-only-release-token"),
        url: new URL(`${base}/release`),
      });
      assert.strictEqual(
        yield* adapter.switchModel("mock-v1", "mock-v2", "op-1"),
        "switched"
      );
      yield* Effect.sleep("300 millis");
      assert.isFalse(closed, "the accepted answer was cut short");
      for (const answer of answers) {
        answer.end("true}");
      }
      yield* Effect.sleep("100 millis");
      assert.isFalse(closed, "the finished answer was not read to its end");
      assert.lengthOf(answers, 1);
    })
  );
}

it.live(
  "gives up on an accepted serving switch answer that never ends",
  () =>
    Effect.gen(function* () {
      const { base, released } = yield* withheld(202);
      const adapter = servingAdapter(new URL(`${base}/health`), {
        token: Redacted.make("test-only-release-token"),
        url: new URL(`${base}/release`),
      });
      assert.strictEqual(
        yield* adapter.switchModel("mock-v1", "mock-v2", "op-1"),
        "switched"
      );
      yield* Effect.sleep("3 seconds");
      yield* released;
    }),
  // The 3.5 second bound plus the release wait outlasts the default limit.
  10_000
);

it.live("releases a refused Immich answer", () =>
  Effect.gen(function* () {
    const { base, released } = yield* withheld(404);
    const client = yield* HttpClient.HttpClient;
    const failure = yield* sendImmich(
      { apiKey: Redacted.make("test-only-immich-key"), baseUrl: base, client },
      HttpClientRequest.get("/assets/missing")
    ).pipe(Effect.flip);
    assert.strictEqual(failure.state, "not-found");
    yield* released;
  }).pipe(Effect.provide(FetchHttpClient.layer))
);

for (const [status, code] of [
  [404, "conflict"],
  [500, "unavailable"],
] as const) {
  it.live(`releases a ${status} Hermes answer`, () =>
    Effect.gen(function* () {
      const { base, released } = yield* withheld(status);
      const hermes = yield* hermesRuns.pipe(
        env({
          CONSOLE_HERMES_API_KEY: "test-only-hermes-key",
          CONSOLE_HERMES_URL: base,
        })
      );
      const failure = yield* hermes.list().pipe(Effect.flip);
      assert.strictEqual(failure.code, code);
      yield* released;
    }).pipe(Effect.provide(FetchHttpClient.layer))
  );
}

it.live("releases a failed metrics answer", () =>
  Effect.gen(function* () {
    const { base, released } = yield* withheld(503);
    // The metrics address is fixed in the source, so the stand-in is reached
    // by sending the same request to it instead.
    const redirected: typeof fetch = (input, init) =>
      globalThis.fetch(
        new URL(
          new URL(String(input)).pathname + new URL(String(input)).search,
          base
        ),
        init
      );
    const failure = yield* liveEvidenceInputs
      .metric("up", 0, Schema.Unknown)
      .pipe(
        Effect.provideService(FetchHttpClient.Fetch, redirected),
        Effect.flip
      );
    assert.strictEqual(failure, "unavailable");
    yield* released;
  })
);

for (const [status, code] of [
  [403, "forbidden"],
  [409, "conflict"],
  [422, "not-eligible"],
  [500, "unavailable"],
] as const) {
  it.live(`releases a ${status} Kubernetes action answer`, () =>
    Effect.gen(function* () {
      const { base, released } = yield* withheld(status);
      const send = yield* kubeTransport.pipe(env({ CONSOLE_K8S_BASE: base }));
      const failure = yield* send(
        HttpClientRequest.get("/api/v1/namespaces/agents/pods/absent")
      ).pipe(Effect.flip);
      assert.strictEqual(failure.code, code);
      yield* released;
    }).pipe(
      Effect.provide(Layer.merge(FetchHttpClient.layer, NodeFileSystem.layer))
    )
  );
}
