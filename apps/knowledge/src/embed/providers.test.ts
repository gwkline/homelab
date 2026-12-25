import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";

import { it } from "@effect/vitest";
import { Effect } from "effect";
import type { HttpClient } from "effect/http";
import { FetchHttpClient } from "effect/http";

import {
  createFakeEmbeddingProvider,
  createOpenAICompatibleProvider,
  embeddingProviderError,
  embeddingProviderFromEnv,
  embeddingVectorProblem,
  isRetryableEmbeddingError,
} from "./providers.ts";

const withHttpFailure = <A, E>(
  effect: Effect.Effect<A, E, HttpClient.HttpClient>
) => Effect.flip(effect).pipe(Effect.provide(FetchHttpClient.layer));

const withHttp = <A, E>(effect: Effect.Effect<A, E, HttpClient.HttpClient>) =>
  effect.pipe(Effect.provide(FetchHttpClient.layer));

it.live("the fake provider is deterministic, normalized, and tagged", () =>
  Effect.gen(function* run() {
    const provider = yield* createFakeEmbeddingProvider("fake/test-model", 8);
    assert.equal(provider.name, "fake");
    assert.equal(provider.model, "fake/test-model");
    assert.equal(provider.dimensions, 8);

    const first = yield* provider.embed(["alpha", "beta"]);
    const again = yield* provider.embed(["alpha", "beta"]);
    assert.deepEqual(first, again, "the same input yields the same vectors");
    assert.equal(first.length, 2);
    for (const vector of first) {
      assert.equal(vector.length, 8);
      let sumOfSquares = 0;
      for (const value of vector) {
        sumOfSquares += value * value;
      }
      assert.ok(
        Math.abs(Math.sqrt(sumOfSquares) - 1) < 1e-12,
        "fake vectors are unit length"
      );
    }
    assert.notDeepEqual(first[0], first[1], "different inputs differ");
  })
);

it.live("the fake provider defaults to the stored model width", () =>
  Effect.gen(function* run() {
    const provider = yield* createFakeEmbeddingProvider();
    assert.equal(provider.model, "fake/384");
    assert.equal(provider.dimensions, 384);
  })
);

it.live("the fake provider refuses a real model tag and a bad width", () =>
  Effect.gen(function* run() {
    const realModel = yield* Effect.flip(
      createFakeEmbeddingProvider("BAAI/bge-small-en-v1.5")
    );
    assert.equal(realModel.kind, "config");
    assert.match(realModel.message, /fake\//u);

    const badWidth = yield* Effect.flip(
      createFakeEmbeddingProvider(undefined, 0)
    );
    assert.equal(badWidth.kind, "config");
  })
);

it("embeddingVectorProblem rejects wrong dims, non-finite, and zero vectors", () => {
  const dims = 4;
  assert.match(embeddingVectorProblem("nope", dims) ?? "", /not an array/u);
  assert.match(embeddingVectorProblem([1, 2], dims) ?? "", /2 dimensions/u);
  assert.match(
    embeddingVectorProblem([1, Number.NaN, 0, 0], dims) ?? "",
    /entry 1/u
  );
  assert.match(
    embeddingVectorProblem([1, Infinity, 0, 0], dims) ?? "",
    /entry 1/u
  );
  assert.match(
    embeddingVectorProblem([0, 0, 0, 0], dims) ?? "",
    /zero vector/u
  );
  assert.equal(embeddingVectorProblem([0.5, -0.5, 0.5, -0.5], dims), null);
});

it("isRetryableEmbeddingError follows the failure kind", () => {
  assert.equal(
    isRetryableEmbeddingError(embeddingProviderError("server", "x")),
    true
  );
  assert.equal(
    isRetryableEmbeddingError(embeddingProviderError("network", "x")),
    true
  );
  assert.equal(
    isRetryableEmbeddingError(embeddingProviderError("rate-limit", "x")),
    true
  );
  assert.equal(
    isRetryableEmbeddingError(embeddingProviderError("http", "x")),
    false
  );
  assert.equal(
    isRetryableEmbeddingError(embeddingProviderError("config", "x")),
    false
  );
  assert.equal(
    isRetryableEmbeddingError(embeddingProviderError("decode", "x")),
    false
  );
});

// --- OpenAI-compatible provider against a real localhost server ---

it.live("the openai-compatible provider sends inputs and maps the answer", () =>
  Effect.gen(function* run() {
    const requests: { auth: string | undefined; body: string; path: string }[] =
      [];
    const server = createServer((request, response) => {
      let body = "";
      request.on("data", (chunk: Buffer) => {
        body += String(chunk);
      });
      request.on("end", () => {
        requests.push({
          auth: request.headers.authorization,
          body,
          path: request.url ?? "",
        });
        if (request.url === "/v1/bad/embeddings") {
          response.writeHead(500, { "content-type": "application/json" });
          response.end(JSON.stringify({ error: "boom" }));
          return;
        }
        if (request.url === "/v1/auth/embeddings") {
          response.writeHead(401, { "content-type": "application/json" });
          response.end(JSON.stringify({ error: "nope" }));
          return;
        }
        if (request.url === "/v1/short/embeddings") {
          response.writeHead(200, { "content-type": "application/json" });
          response.end(JSON.stringify({ data: [{ embedding: [1, 2, 3, 4] }] }));
          return;
        }
        if (request.url === "/v1/malformed/embeddings") {
          response.writeHead(200, { "content-type": "application/json" });
          response.end("not json");
          return;
        }
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            data: [0, 1].map((index) => ({
              embedding: [0.1 * (index + 1), -0.2, 0.3, 0.4],
            })),
          })
        );
      });
    });
    yield* Effect.acquireRelease(
      Effect.promise(async () => {
        server.listen(0, "127.0.0.1");
        await once(server, "listening");
      }),
      () =>
        Effect.promise(async () => {
          server.close();
          await once(server, "close");
        })
    );
    const address = server.address();
    assert.ok(address !== null && typeof address === "object");
    const baseUrl = `http://127.0.0.1:${address.port}/v1`;

    const provider = yield* withHttp(
      createOpenAICompatibleProvider({
        apiKey: "secret-token",
        baseUrl,
        dimensions: 4,
        model: "test-embed",
      })
    );
    assert.equal(provider.name, "openai-compatible");
    assert.equal(provider.model, "test-embed");
    assert.equal(provider.dimensions, 4);

    const vectors = yield* provider.embed(["first", "second"]);
    assert.equal(requests[0]?.path, "/v1/embeddings");
    assert.equal(requests[0]?.auth, "Bearer secret-token");
    assert.equal(
      requests[0]?.body,
      JSON.stringify({ input: ["first", "second"], model: "test-embed" })
    );
    assert.deepEqual(vectors, [
      [0.1, -0.2, 0.3, 0.4],
      [0.2, -0.2, 0.3, 0.4],
    ]);

    const bad = yield* withHttpFailure(
      createOpenAICompatibleProvider({
        baseUrl: `${baseUrl}/bad`,
        dimensions: 4,
        model: "m",
      }).pipe(Effect.flatMap((openai) => openai.embed(["x"])))
    );
    assert.equal(bad.kind, "server");
    assert.equal(bad.status, 500);
    assert.equal(bad.retryable, true);

    const auth = yield* withHttpFailure(
      createOpenAICompatibleProvider({
        apiKey: "k",
        baseUrl: `${baseUrl}/auth`,
        dimensions: 4,
        model: "m",
      }).pipe(Effect.flatMap((openai) => openai.embed(["x"])))
    );
    assert.equal(auth.kind, "http");
    assert.equal(auth.status, 401);
    assert.equal(auth.retryable, false);

    const short = yield* withHttpFailure(
      createOpenAICompatibleProvider({
        baseUrl: `${baseUrl}/short`,
        dimensions: 4,
        model: "m",
      }).pipe(Effect.flatMap((openai) => openai.embed(["x", "y"])))
    );
    assert.equal(short.kind, "decode");
    assert.match(short.message, /1 vectors for 2 inputs/u);
    assert.equal(short.retryable, true);

    const malformed = yield* withHttpFailure(
      createOpenAICompatibleProvider({
        baseUrl: `${baseUrl}/malformed`,
        dimensions: 4,
        model: "m",
      }).pipe(Effect.flatMap((openai) => openai.embed(["x"])))
    );
    assert.equal(malformed.kind, "decode");
  })
);

it.live("a blank API key leaves the endpoint unauthenticated", () =>
  Effect.gen(function* run() {
    const auth: (string | undefined)[] = [];
    const server = createServer((request, response) => {
      auth.push(request.headers.authorization);
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ data: [{ embedding: [1, 0, 0, 0] }] }));
    });
    yield* Effect.acquireRelease(
      Effect.promise(async () => {
        server.listen(0, "127.0.0.1");
        await once(server, "listening");
      }),
      () => Effect.sync(() => server.close())
    );
    const address = server.address();
    assert.ok(address !== null && typeof address === "object");

    const provider = yield* withHttp(
      embeddingProviderFromEnv({
        KNOWLEDGE_EMBEDDING_API_KEY: "",
        KNOWLEDGE_EMBEDDING_BASE_URL: `http://127.0.0.1:${address.port}/v1`,
        KNOWLEDGE_EMBEDDING_DIMENSIONS: "4",
        KNOWLEDGE_EMBEDDING_PROVIDER: "openai",
      })
    );
    yield* provider.embed(["first"]);
    assert.deepEqual(auth, [undefined]);
  })
);

it.live("the openai-compatible provider refuses an invalid base url", () =>
  Effect.gen(function* run() {
    const error = yield* withHttpFailure(
      createOpenAICompatibleProvider({
        baseUrl: "ftp://embeddings.svc/v1",
        dimensions: 4,
        model: "m",
      })
    );
    assert.equal(error.kind, "config");
  })
);

// --- configuration and env selection ---

it.live("the provider, model, and dimensions come from configuration", () =>
  Effect.gen(function* run() {
    const fake = yield* withHttp(embeddingProviderFromEnv({}));
    assert.equal(fake.name, "fake");
    assert.equal(fake.model, "fake/384", "fake vectors carry a fake tag");
    assert.equal(fake.dimensions, 384);

    const configured = yield* withHttp(
      embeddingProviderFromEnv({
        KNOWLEDGE_EMBEDDING_DIMENSIONS: "4",
        KNOWLEDGE_EMBEDDING_MODEL: "BAAI/bge-small-en-v1.5",
        KNOWLEDGE_EMBEDDING_PROVIDER: "fake",
      })
    );
    assert.equal(
      configured.model,
      "fake/4",
      "a configured model name never lands on fake vectors"
    );
    assert.equal(configured.dimensions, 4);

    const unknown = yield* withHttpFailure(
      embeddingProviderFromEnv({ KNOWLEDGE_EMBEDDING_PROVIDER: "quantum" })
    );
    assert.equal(unknown.kind, "config");
    assert.match(unknown.message, /unknown KNOWLEDGE_EMBEDDING_PROVIDER/u);

    const missingBase = yield* withHttpFailure(
      embeddingProviderFromEnv({ KNOWLEDGE_EMBEDDING_PROVIDER: "openai" })
    );
    assert.equal(missingBase.kind, "config");
    assert.match(missingBase.message, /KNOWLEDGE_EMBEDDING_BASE_URL/u);

    const badDimensions = yield* withHttpFailure(
      embeddingProviderFromEnv({
        KNOWLEDGE_EMBEDDING_DIMENSIONS: "0",
        KNOWLEDGE_EMBEDDING_PROVIDER: "fake",
      })
    );
    assert.equal(badDimensions.kind, "config");

    const openai = yield* withHttp(
      embeddingProviderFromEnv({
        KNOWLEDGE_EMBEDDING_BASE_URL: "http://embeddings.svc:80/v1",
        KNOWLEDGE_EMBEDDING_PROVIDER: "openai",
      })
    );
    assert.equal(openai.name, "openai-compatible");
    assert.equal(openai.model, "BAAI/bge-small-en-v1.5");
    assert.equal(openai.dimensions, 384);
  })
);
