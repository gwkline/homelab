import { createServer } from "node:http";
import type { Server } from "node:http";

import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { makeKubernetesLive } from "@homelab/k8s/live";
import { defaultPolicy } from "@homelab/k8s/reconnect";
import { ConfigProvider, Context, Effect, Layer, Schema, Stream } from "effect";
import { FetchHttpClient } from "effect/http";
import { assert } from "vitest";

import { NamespacesState } from "../namespaces-state.ts";
import { credentialSyncOf, ExternalSecretsState } from "./external-secrets.ts";

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

interface Script {
  readonly ends?: boolean;
  // Fails or closes before the bookmark that ends the initial events.
  readonly unfinished?: boolean;
  granted: boolean;
  readonly items: readonly unknown[];
  readonly lines: readonly unknown[];
  watches: number;
}

// Lists always answer; watches are refused until granted, then send their
// lines and stay open.
const fakeApi = (script: Script) =>
  Effect.acquireRelease(
    Effect.callback<{ port: number; server: Server }>((resume) => {
      const server = createServer((request, response) => {
        const url = request.url ?? "";
        if (!url.includes("watch=true")) {
          response.writeHead(200, { "content-type": "application/json" });
          response.end(
            encodeJson({
              items: url.includes("clustersecretstores") ? [] : script.items,
              metadata: { resourceVersion: "1" },
            })
          );
          return;
        }
        script.watches += 1;
        if (!script.granted) {
          response.writeHead(403).end("{}");
          return;
        }
        response.writeHead(200, { "content-type": "application/json" });
        response.flushHeaders();
        const initial = [
          ...script.items.map((object) => ({ object, type: "ADDED" })),
          {
            object: {
              metadata: {
                annotations: { "k8s.io/initial-events-end": "true" },
                resourceVersion: "1",
              },
            },
            type: "BOOKMARK",
          },
        ];
        const sent = url.includes("clustersecretstores") ? [] : initial;
        for (const line of [
          ...(script.unfinished ? [] : sent),
          ...script.lines,
        ]) {
          response.write(`${encodeJson(line)}\n`);
        }
        if (script.ends) {
          response.end();
        }
      });
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        resume(
          Effect.succeed({
            port: typeof address === "object" ? (address?.port ?? 0) : 0,
            server,
          })
        );
      });
    }),
    ({ server }) =>
      Effect.sync(() => {
        server.closeAllConnections();
        server.close();
      })
  );

const kubernetesFor = (port: number) =>
  makeKubernetesLive({ ...defaultPolicy, baseMs: 10, capMs: 10 }).pipe(
    Layer.provide([
      FetchHttpClient.layer,
      NodeFileSystem.layer,
      ConfigProvider.layer(
        ConfigProvider.fromEnvRecord({
          CONSOLE_K8S_BASE: `http://127.0.0.1:${port}`,
          CONSOLE_K8S_TOKEN: "synthetic",
        })
      ),
    ])
  );

const resource = (metadata: Record<string, unknown>) => ({
  metadata,
  status: { conditions: "broken" },
});

it.live("a row known only by uid is updated in place and deleted", () =>
  Effect.gen(function* () {
    const nameless = resource({ uid: "only-uid" });
    const renamed = resource({ name: "named", uid: "named-uid" });
    const script: Script = {
      granted: true,
      items: [nameless, renamed],
      lines: [
        { object: nameless, type: "MODIFIED" },
        { object: resource({ uid: "named-uid" }), type: "MODIFIED" },
        { object: nameless, type: "DELETED" },
        { object: resource({ uid: "named-uid" }), type: "DELETED" },
      ],
      watches: 0,
    };
    const { port } = yield* fakeApi(script);
    const context = yield* Layer.build(
      ExternalSecretsState.layer.pipe(Layer.provide(kubernetesFor(port)))
    );
    const observed: number[] = [];
    yield* Context.get(context, ExternalSecretsState).changes.pipe(
      Stream.filter(({ secrets }) => secrets.status === "live"),
      Stream.map((state) => credentialSyncOf(state).observed),
      Stream.runForEach((count) =>
        Effect.sync(() => {
          observed.push(count);
        })
      ),
      Effect.timeoutOption("1500 millis")
    );
    assert.isAtMost(Math.max(...observed), 2);
    assert.equal(observed.at(-1), 0);
  })
);

for (const type of ["ADDED", "MODIFIED"]) {
  it.live(`a live ${type} under another uid keeps the incident`, () =>
    Effect.gen(function* () {
      const metadata = { name: "secret", namespace: "synthetic" };
      const script: Script = {
        granted: true,
        items: [resource({ ...metadata, uid: "one" })],
        lines: [
          {
            object: {
              metadata: { ...metadata, uid: "two" },
              status: { conditions: [{ status: "True", type: "Ready" }] },
            },
            type,
          },
        ],
        watches: 0,
      };
      const { port } = yield* fakeApi(script);
      const context = yield* Layer.build(
        ExternalSecretsState.layer.pipe(Layer.provide(kubernetesFor(port)))
      );
      const unknown: number[] = [];
      yield* Context.get(context, ExternalSecretsState).changes.pipe(
        Stream.filter(({ secrets }) => secrets.status === "live"),
        Stream.runForEach((state) =>
          Effect.sync(() => {
            unknown.push(credentialSyncOf(state).unknown);
          })
        ),
        Effect.timeoutOption("500 millis")
      );
      assert.isAtLeast(script.watches, 2);
      assert.deepEqual([...new Set(unknown)], [1]);
    })
  );
}

it.live("an immediately expired watch is never live", () =>
  Effect.gen(function* () {
    const script: Script = {
      granted: true,
      items: [],
      lines: [{ object: { code: 410 }, type: "ERROR" }],
      unfinished: true,
      watches: 0,
    };
    const { port } = yield* fakeApi(script);
    const context = yield* Layer.build(
      NamespacesState.layer.pipe(Layer.provide(kubernetesFor(port)))
    );
    const seen: string[] = [];
    yield* Context.get(context, NamespacesState).changes.pipe(
      Stream.runForEach(({ status }) =>
        Effect.sync(() => {
          seen.push(status);
        })
      ),
      Effect.timeoutOption("500 millis")
    );
    assert.isAtLeast(script.watches, 2);
    assert.notInclude(seen, "live");
  })
);

it.live("a watch that closes without an event is never live", () =>
  Effect.gen(function* () {
    const script: Script = {
      ends: true,
      granted: true,
      items: [],
      lines: [],
      unfinished: true,
      watches: 0,
    };
    const { port } = yield* fakeApi(script);
    const context = yield* Layer.build(
      NamespacesState.layer.pipe(Layer.provide(kubernetesFor(port)))
    );
    const seen: string[] = [];
    yield* Context.get(context, NamespacesState).changes.pipe(
      Stream.runForEach(({ status }) =>
        Effect.sync(() => {
          seen.push(status);
        })
      ),
      Effect.timeoutOption("500 millis")
    );
    assert.isAtLeast(script.watches, 2);
    assert.notInclude(seen, "live");
  })
);

it.live("a feed refused its watch recovers once the grant returns", () =>
  Effect.gen(function* () {
    const script: Script = {
      granted: false,
      items: [
        {
          metadata: {
            creationTimestamp: "2026-01-01T00:00:00Z",
            name: "synthetic",
          },
          status: { phase: "Active" },
        },
      ],
      lines: [],
      watches: 0,
    };
    const { port } = yield* fakeApi(script);
    const context = yield* Layer.build(
      NamespacesState.layer.pipe(Layer.provide(kubernetesFor(port)))
    );
    const state = Context.get(context, NamespacesState);
    const seen: string[] = [];
    yield* state.changes.pipe(
      Stream.takeUntil(({ status }) => status === "live"),
      Stream.runForEach(({ status }) =>
        Effect.gen(function* () {
          seen.push(status);
          if (status === "permission-denied") {
            yield* Effect.sleep("100 millis");
            script.granted = true;
          }
        })
      ),
      Effect.timeout("5 seconds")
    );
    assert.include(seen, "permission-denied");
    assert.equal(seen.at(-1), "live");
  })
);
