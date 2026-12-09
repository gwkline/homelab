import { createServer } from "node:http";

import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { Cause, ConfigProvider, Effect, Exit, Layer } from "effect";
import type { Scope } from "effect";
import { FetchHttpClient } from "effect/http";
import { assert } from "vitest";

import { DevTools } from "../src/devtools.ts";
import { DevToolsError } from "../src/errors.ts";
import { DevToolsLive } from "../src/live.ts";

interface Answer {
  readonly body: string;
  readonly status: number;
}

type HandlerResult = Answer | "destroy" | null;
type Handler = (url: string) => HandlerResult;

const noAnswer: Handler = () => null;

interface FakeK8s {
  readonly close: Effect.Effect<void>;
  readonly port: number;
  readonly requests: string[];
  readonly setHandler: (handler: Handler) => void;
}

const startFakeK8s = (): Effect.Effect<FakeK8s, never, Scope.Scope> =>
  Effect.suspend(() => {
    const requests: string[] = [];
    let handler: Handler = noAnswer;
    const server = createServer((request, response) => {
      const url = request.url ?? "";
      requests.push(url);
      const answer = handler(url);
      if (answer === null) {
        response
          .writeHead(404, { "content-type": "application/json" })
          .end('{"message":"not found"}');
        return;
      }
      if (answer === "destroy") {
        request.socket.destroy();
        return;
      }
      response
        .writeHead(answer.status, { "content-type": "application/json" })
        .end(answer.body);
    });
    return Effect.acquireRelease(
      Effect.promise(
        () =>
          new Promise<FakeK8s>((resolve, reject) => {
            server.once("error", reject);
            server.listen(0, "127.0.0.1", () => {
              const address = server.address();
              const port =
                typeof address === "object" && address !== null
                  ? address.port
                  : 0;
              resolve({
                close: Effect.promise(
                  () => new Promise<void>((done) => server.close(() => done()))
                ),
                port,
                requests,
                setHandler: (next) => {
                  handler = next;
                },
              });
            });
          })
      ),
      (api) => api.close
    );
  });

const session = (port: number, env: Record<string, string>) =>
  DevToolsLive.pipe(
    Layer.provide(
      Layer.mergeAll(
        FetchHttpClient.layer,
        NodeFileSystem.layer,
        Layer.succeed(
          ConfigProvider.ConfigProvider,
          ConfigProvider.fromEnvRecord({
            PANEL_K8S_BASE: `http://127.0.0.1:${port}`,
            ...env,
          })
        )
      )
    )
  );

const firstError = <A>(
  effect: Effect.Effect<A, DevToolsError>
): Effect.Effect<DevToolsError> =>
  Effect.flatMap(Effect.exit(effect), (result) => {
    if (Exit.isSuccess(result)) {
      return Effect.die(new Error("expected a failure"));
    }
    const error = Cause.squash(result.cause);
    if (error instanceof DevToolsError) {
      return Effect.succeed(error);
    }
    return Effect.die(new Error("expected a typed DevToolsError"));
  });

const ingressBody = (hostname: string): Answer => ({
  body: JSON.stringify({
    status: { loadBalancer: { ingress: [{ hostname }] } },
  }),
  status: 200,
});

const serviceBody = (app: string, port: number): Answer => ({
  body: JSON.stringify({
    spec: { ports: [{ port }], selector: { app } },
  }),
  status: 200,
});

const podsBody = (app: string, ready: boolean): Answer => ({
  body: JSON.stringify({
    items: [
      {
        metadata: { labels: { app }, namespace: "agents" },
        status: {
          conditions: [{ status: ready ? "True" : "False", type: "Ready" }],
        },
      },
    ],
  }),
  status: 200,
});

it.live(
  "the live snapshot discovers the tailnet and never probes Homepage",
  () =>
    Effect.gen(function* () {
      const api = yield* startFakeK8s();
      api.setHandler((url) => {
        if (
          url === "/apis/networking.k8s.io/v1/namespaces/agents/ingresses/panel"
        ) {
          return ingressBody("panel.tailtest.example");
        }
        if (url === "/api/v1/namespaces/agents/services/headlamp") {
          return serviceBody("headlamp", 80);
        }
        if (url === "/api/v1/pods") {
          return podsBody("headlamp", true);
        }
        return null;
      });

      const devtools = yield* Effect.provide(DevTools, session(api.port, {}));
      const snapshot = yield* devtools.snapshot;
      assert.deepEqual(snapshot.tailnet, {
        configured: true,
        name: "tailtest.example",
      });
      const headlamp = snapshot.tools.find(
        (tool) => tool.tool.name === "Headlamp"
      );
      assert.ok(headlamp);
      assert.equal(headlamp.health.status, "healthy");
      assert.equal(headlamp.health.url, "https://headlamp.tailtest.example");
      // The in-cluster probe cannot resolve the service DNS in this mock, and a
      // network-level failure must not flip the card to unhealthy.
      assert.ok(headlamp.health.detail?.includes("not probed"));
      const grafana = snapshot.tools.find(
        (tool) => tool.tool.name === "Grafana"
      );
      assert.ok(grafana);
      assert.equal(grafana.health.status, "unconfigured");
      assert.ok(
        snapshot.tools.every(
          (state) =>
            !/homepage/iu.test(
              `${state.tool.name} ${state.tool.description} ${state.tool.urlTemplate}`
            )
        )
      );
      assert.ok(api.requests.every((url) => !url.includes("homepage")));
      yield* api.close;
    })
);

it.live(
  "PANEL_TAILNET_NAME overrides discovery without reading the Ingress",
  () =>
    Effect.gen(function* () {
      const api = yield* startFakeK8s();
      api.setHandler((url) =>
        url === "/api/v1/pods" ? { body: '{"items":[]}', status: 200 } : null
      );
      const devtools = yield* Effect.provide(
        DevTools,
        session(api.port, { PANEL_TAILNET_NAME: "override.example" })
      );
      const snapshot = yield* devtools.snapshot;
      assert.deepEqual(snapshot.tailnet, {
        configured: true,
        name: "override.example",
      });
      assert.ok(!api.requests.some((url) => url.includes("ingresses")));
      yield* api.close;
    })
);

it.live("a pod-list server error keeps its kind and status", () =>
  Effect.gen(function* () {
    const api = yield* startFakeK8s();
    api.setHandler((url) => {
      if (url === "/api/v1/namespaces/agents/services/headlamp") {
        return serviceBody("headlamp", 80);
      }
      if (url === "/api/v1/pods") {
        return { body: "{}", status: 500 };
      }
      return null;
    });
    const devtools = yield* Effect.provide(
      DevTools,
      session(api.port, { PANEL_TAILNET_NAME: "tailtest.example" })
    );
    const error = yield* firstError(devtools.snapshot);
    assert.equal(error.kind, "http");
    assert.equal(error.status, 500);
    yield* api.close;
  })
);

it.live("a malformed pod list is a decode error, not an empty cluster", () =>
  Effect.gen(function* () {
    const api = yield* startFakeK8s();
    api.setHandler((url) => {
      if (url === "/api/v1/namespaces/agents/services/headlamp") {
        return serviceBody("headlamp", 80);
      }
      if (url === "/api/v1/pods") {
        return { body: "<html>gateway error</html>", status: 200 };
      }
      return null;
    });
    const devtools = yield* Effect.provide(
      DevTools,
      session(api.port, { PANEL_TAILNET_NAME: "tailtest.example" })
    );
    const error = yield* firstError(devtools.snapshot);
    assert.equal(error.kind, "decode");
    yield* api.close;
  })
);

it.live("a dropped pod-list connection is a network error", () =>
  Effect.gen(function* () {
    const api = yield* startFakeK8s();
    api.setHandler((url) => {
      if (url === "/api/v1/namespaces/agents/services/headlamp") {
        return serviceBody("headlamp", 80);
      }
      if (url === "/api/v1/pods") {
        return "destroy";
      }
      return null;
    });
    const devtools = yield* Effect.provide(
      DevTools,
      session(api.port, { PANEL_TAILNET_NAME: "tailtest.example" })
    );
    const error = yield* firstError(devtools.snapshot);
    assert.equal(error.kind, "network");
    yield* api.close;
  })
);
