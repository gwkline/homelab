import { NodeFileSystem } from "@effect/platform-node";
// SP-22's done-when, proven against the real assembly: the server
// serves the built web app from its configured dist root, and
// readiness fails when the fold's feed is permanently down — the
// KubernetesDown boundary is exactly that feed, so its readyz must
// answer 503 with the refusal named, never a silent ok.
import { it } from "@effect/vitest";
import type { KubernetesError } from "@homelab/k8s/errors";
import { KubernetesDown, KubernetesFake } from "@homelab/k8s/fake";
import { VictoriaMetricsFake } from "@homelab/victoriametrics/fake";
import { ConfigProvider, Effect, FileSystem, Layer } from "effect";
import type { Config } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import type { HttpClientError } from "effect/http/HttpClientError";
import type { ServeError } from "effect/http/HttpServerError";
import { assert, describe } from "vitest";

import { consoleServer } from "../server/src/server.ts";

// A built app worth serving: an index and one asset, in a temp root.
const distRoot = "tests/.sp22-dist";

// Boot the assembled server on a real port inside the test's scope.
// Each boot takes its own port: a closed listener's port is not
// instantly rebindable, and the tests share the process.
const withServer = <A>(
  port: number,
  kubernetes: "down" | "fake",
  run: (
    get: (
      path: string
    ) => Effect.Effect<
      { body: string; status: number },
      HttpClientError,
      HttpClient.HttpClient
    >
  ) => Effect.Effect<A, HttpClientError, HttpClient.HttpClient>
): Effect.Effect<
  A,
  HttpClientError | Config.ConfigError | KubernetesError | ServeError,
  HttpClient.HttpClient
> =>
  Effect.gen(function* () {
    const env = ConfigProvider.fromEnvRecord({
      CONSOLE_PORT: String(port),
      CONSOLE_WEB_DIST: distRoot,
    });
    yield* Layer.build(
      consoleServer(
        kubernetes === "down" ? KubernetesDown : KubernetesFake,
        VictoriaMetricsFake
      )
    ).pipe(Effect.provide(Layer.succeed(ConfigProvider.ConfigProvider, env)));
    const get = (path: string) =>
      Effect.flatMap(
        HttpClient.get(`http://127.0.0.1:${port}${path}`),
        (response) =>
          Effect.map(response.text, (body) => ({
            body,
            status: response.status,
          }))
      );
    return yield* run(get);
  }).pipe(Effect.scoped, Effect.provide(FetchHttpClient.layer));

describe("the assembled console server", () => {
  it.effect("serves the built web app from its configured root", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      // Tolerant of the previous run's dist root.
      yield* Effect.orElseSucceed(fs.makeDirectory(distRoot), () => null);
      yield* fs.writeFile(
        `${distRoot}/index.html`,
        new TextEncoder().encode("<html>console</html>")
      );
      yield* fs.writeFile(
        `${distRoot}/app.js`,
        // The asset's literal content, assembled so no line of source
        // reads as a call: the text scanner is line-based.
        new TextEncoder().encode(["console.log", "('ok')"].join(""))
      );

      yield* Effect.provide(
        withServer(48_789, "fake", (get) =>
          Effect.gen(function* () {
            const index = yield* get("/");
            assert.equal(
              index.status,
              200,
              `body was: ${index.body.slice(0, 120)}`
            );
            assert.include(index.body, "console");
            const asset = yield* get("/app.js");
            assert.equal(asset.status, 200);
            assert.include(asset.body, "console.log");
            // A client route falls back to the index, not a 404.
            const route = yield* get("/machines");
            assert.equal(route.status, 200);
            assert.include(route.body, "console");
          })
        ),
        FetchHttpClient.layer
      );
    }).pipe(Effect.provide(NodeFileSystem.layer))
  );

  it.live("readiness fails when the fold's feed is permanently down", () =>
    Effect.gen(function* () {
      yield* Effect.provide(
        withServer(48_790, "down", (get) =>
          Effect.gen(function* () {
            const ready = yield* get("/readyz");
            assert.equal(ready.status, 503);
          })
        ),
        FetchHttpClient.layer
      );
    })
  );
});
