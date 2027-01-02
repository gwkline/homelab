// Assembly checks use only the fixture Kubernetes/metrics boundaries and a
// temporary allowlist. They exercise the same HTTP and WebSocket listeners
// as production without reaching a cluster or the external metrics service.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import nodePath from "node:path";

import { it } from "@effect/vitest";
import type { KubernetesError } from "@homelab/k8s/errors";
import { KubernetesDown, KubernetesFake } from "@homelab/k8s/fake";
import { VictoriaMetricsFake } from "@homelab/victoriametrics/fake";
import { ConfigProvider, Effect, Layer } from "effect";
import type { Config } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import type { HttpClientError } from "effect/http/HttpClientError";
import type { ServeError } from "effect/http/HttpServerError";
import { afterAll, assert, describe } from "vitest";

import { consoleServer } from "../server/src/server.ts";

// A built app worth serving: an index and content-hashed assets directory.
const distRoot = mkdtempSync(nodePath.join(tmpdir(), "console-fixture-dist-"));
mkdirSync(nodePath.join(distRoot, "assets"));
writeFileSync(nodePath.join(distRoot, "index.html"), "<html>console</html>");
writeFileSync(
  nodePath.join(distRoot, "assets", "app.js"),
  `built asset ${"payload ".repeat(200)}`
);
const fixtureAuthDir = mkdtempSync(
  nodePath.join(tmpdir(), "console-fixture-auth-")
);
writeFileSync(
  nodePath.join(fixtureAuthDir, "users"),
  "fixture=gavin@example.com\n"
);

const websocketHandshake = (
  port: number,
  headers: Record<string, string>,
  path = "/rpc"
): Effect.Effect<number> =>
  Effect.callback<number>((resume) => {
    const req = httpRequest({
      host: "127.0.0.1",
      method: "GET",
      path,
      port,
      headers: {
        connection: "Upgrade",
        "sec-websocket-key": Buffer.from("console-test-123").toString("base64"),
        "sec-websocket-version": "13",
        upgrade: "websocket",
        ...headers,
      },
    });
    req.once("upgrade", (response, socket) => {
      socket.destroy();
      resume(Effect.succeed(response.statusCode ?? 0));
    });
    req.once("response", (response) => {
      response.resume();
      resume(Effect.succeed(response.statusCode ?? 0));
    });
    req.once("error", () => resume(Effect.succeed(0)));
    req.end();
  });

// A port the system has just handed out and taken back. A fixed number
// collides with whatever else is listening on the machine, such as another
// run of this suite.
const freePort = Effect.callback<number>((resume) => {
  const probe = createServer();
  probe.listen(0, () => {
    const address = probe.address();
    const port = typeof address === "object" ? (address?.port ?? 0) : 0;
    probe.close(() => resume(Effect.succeed(port)));
  });
});

// Boot the assembled server on a real port inside the test's scope.
// Each boot takes its own port: a closed listener's port is not
// instantly rebindable, and the tests share the process.
const withServer = <A>(
  kubernetes: "down" | "fake",
  run: (
    get: (
      path: string,
      headers?: Readonly<Record<string, string>>
    ) => Effect.Effect<
      {
        body: string;
        headers: Readonly<Record<string, string | undefined>>;
        status: number;
      },
      HttpClientError,
      HttpClient.HttpClient
    >,
    port: number
  ) => Effect.Effect<A, HttpClientError, HttpClient.HttpClient>
): Effect.Effect<
  A,
  HttpClientError | Config.ConfigError | KubernetesError | ServeError,
  HttpClient.HttpClient
> =>
  Effect.gen(function* () {
    const port = yield* freePort;
    const env = ConfigProvider.fromEnvRecord({
      CONSOLE_PORT: String(port),
      CONSOLE_WEB_DIST: distRoot,
      // Explicit fixture-only auth configuration; production has no bypass.
      CONSOLE_AUTH_DIR: fixtureAuthDir,
      CONSOLE_TRUST_TAILNET_LOGIN: "true",
    });
    yield* Layer.build(
      consoleServer(
        kubernetes === "down" ? KubernetesDown : KubernetesFake,
        VictoriaMetricsFake
      )
    ).pipe(Effect.provide(Layer.succeed(ConfigProvider.ConfigProvider, env)));
    const get = (path: string, headers?: Readonly<Record<string, string>>) =>
      Effect.flatMap(
        HttpClient.get(`http://127.0.0.1:${port}${path}`, { headers }),
        (response) =>
          Effect.map(response.text, (body) => ({
            body,
            headers: response.headers ?? {},
            status: response.status,
          }))
      );
    return yield* run(get, port);
  }).pipe(Effect.scoped, Effect.provide(FetchHttpClient.layer));

describe("the assembled console server", () => {
  it.effect("serves assets and client routes with correct cache behavior", () =>
    withServer("fake", (get) =>
      Effect.gen(function* () {
        const index = yield* get("/");
        assert.equal(
          index.status,
          200,
          `body was: ${index.body.slice(0, 120)}`
        );
        assert.include(index.body, "console");
        assert.equal(index.headers["cache-control"], "no-cache");
        const asset = yield* get("/assets/app.js");
        assert.equal(asset.status, 200);
        assert.include(asset.body, "built asset");
        assert.equal(
          asset.headers["cache-control"],
          "public, max-age=31536000, immutable"
        );
        const compressed = yield* get("/assets/app.js", {
          "accept-encoding": "gzip",
        });
        assert.equal(compressed.headers["content-encoding"], "gzip");
        // A client route falls back to the index, not a 404.
        const route = yield* get("/machines");
        assert.equal(route.status, 200);
        assert.include(route.body, "console");
        const missingAsset = yield* get("/assets/missing.js");
        assert.equal(missingAsset.status, 404);
      })
    ).pipe(Effect.provide(FetchHttpClient.layer))
  );

  it.live(
    "accepts allowed same-origin tailnet WebSocket handshakes and denies invalid ones",
    () =>
      withServer("fake", (get, port) =>
        Effect.gen(function* () {
          const accepted = yield* websocketHandshake(port, {
            "sec-fetch-site": "same-origin",
            "tailscale-user-login": "gavin@example.com",
          });
          assert.equal(accepted, 101);
          assert.equal(yield* websocketHandshake(port, {}), 403);
          // Guarding every upgrade makes router path normalization irrelevant:
          // none of these spellings can reach a registered RPC without auth.
          for (const path of [
            "/rpc/",
            "/rpc/logs",
            "/rpc/overview-evidence",
            "/%72pc",
            "/rpc?format=ndjson",
            "//rpc",
            "/rpc%2f",
          ]) {
            assert.equal(
              yield* websocketHandshake(port, {}, path),
              403,
              `unauthenticated upgrade was accepted for ${path}`
            );
          }
          assert.equal(
            yield* websocketHandshake(port, { upgrade: "h2c, WebSocket" }),
            403
          );
          assert.equal(
            yield* websocketHandshake(
              port,
              {
                "sec-fetch-site": "same-origin",
                "tailscale-user-login": "gavin@example.com",
              },
              "/rpc?format=ndjson"
            ),
            101
          );
          assert.equal(
            yield* websocketHandshake(
              port,
              {
                "sec-fetch-site": "same-origin",
                "tailscale-user-login": "gavin@example.com",
              },
              "/rpc/overview-evidence"
            ),
            101
          );
          assert.equal(
            yield* websocketHandshake(port, {
              authorization: "Bearer anything",
            }),
            403
          );
          assert.equal(
            yield* websocketHandshake(port, {
              origin: `http://127.0.0.1:${port}`,
              "tailscale-user-login": "gavin@example.com",
            }),
            101
          );
          assert.equal(
            yield* websocketHandshake(port, {
              origin: "https://attacker.invalid",
              "tailscale-user-login": "gavin@example.com",
            }),
            403
          );
          assert.equal(
            yield* websocketHandshake(port, {
              "sec-fetch-site": "cross-site",
              "tailscale-user-login": "gavin@example.com",
            }),
            403
          );
          assert.equal(
            yield* websocketHandshake(port, {
              "sec-fetch-site": "same-origin",
              "tailscale-user-login": "stranger@example.com",
            }),
            403
          );
          // An allowed Console login has no Photos access by default.
          const capacity = yield* get("/api/photos/capacity", {
            "sec-fetch-site": "same-origin",
            "tailscale-user-login": "gavin@example.com",
          });
          assert.equal(capacity.status, 403);
          assert.equal(capacity.headers["cache-control"], "private, no-store");
          assert.equal(capacity.body, '{"state":"denied"}');
          const ready = yield* get("/readyz");
          assert.equal(ready.status, 200);
        })
      ).pipe(Effect.provide(FetchHttpClient.layer))
  );

  it.live("readiness fails when the fold's feed is permanently down", () =>
    Effect.gen(function* () {
      yield* Effect.provide(
        withServer("down", (get) =>
          Effect.gen(function* () {
            const live = yield* get("/healthz");
            assert.equal(live.status, 200);
            const models = yield* get("/healthz/models");
            assert.equal(models.status, 200);
            assert.equal(
              models.body,
              '{"homelab":"unconfigured","mac":"unconfigured","ok":true}'
            );
            const ready = yield* get("/readyz");
            assert.equal(ready.status, 503);
          })
        ),
        FetchHttpClient.layer
      );
    })
  );
});

afterAll(() => {
  rmSync(fixtureAuthDir, { recursive: true, force: true });
  rmSync(distRoot, { recursive: true, force: true });
});
