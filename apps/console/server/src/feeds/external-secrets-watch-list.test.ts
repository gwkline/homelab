import { createServer } from "node:http";
import type { Server, ServerResponse } from "node:http";

import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { makeKubernetesLive } from "@homelab/k8s/live";
import { defaultPolicy } from "@homelab/k8s/reconnect";
import { ConfigProvider, Context, Effect, Layer, Schema, Stream } from "effect";
import { FetchHttpClient } from "effect/http";
import { assert } from "vitest";

import { ExternalSecretsState } from "./external-secrets.ts";

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const healthy = {
  object: {
    metadata: { name: "healthy", namespace: "synthetic", uid: "healthy" },
    status: { conditions: [{ status: "True", type: "Ready" }] },
  },
  type: "ADDED",
};
const failed = {
  object: {
    ...healthy.object,
    status: { conditions: [{ status: "False", type: "Ready" }] },
  },
  type: "MODIFIED",
};
const bookmark = (annotations: Record<string, string>) => ({
  object: { metadata: { annotations, resourceVersion: "2" } },
  type: "BOOKMARK",
});
const endOfInitial = bookmark({ "k8s.io/initial-events-end": "true" });
const unversioned = (version: { readonly resourceVersion?: string }) => ({
  object: {
    metadata: {
      annotations: { "k8s.io/initial-events-end": "true" },
      ...version,
    },
  },
  type: "BOOKMARK",
});
const expired = { object: { code: 410 }, type: "ERROR" };

interface Answer {
  readonly ends?: boolean;
  readonly lines: readonly unknown[];
  readonly status?: number;
}

// Answers every ExternalSecret watch the same way and keeps each response so
// a test can write to it later. Lists answer too, as a real server's would.
const fakeApi = (answer: Answer) =>
  Effect.acquireRelease(
    Effect.callback<{
      port: number;
      retried: Promise<boolean>;
      server: Server;
      urls: string[];
      watches: ServerResponse[];
    }>((resume) => {
      const urls: string[] = [];
      const watches: ServerResponse[] = [];
      const second = Promise.withResolvers<boolean>();
      const server = createServer((request, response) => {
        const url = request.url ?? "";
        const stores = url.includes("clustersecretstores");
        if (stores || !url.includes("watch=true")) {
          response.writeHead(200, { "content-type": "application/json" });
          response.end(
            encodeJson({
              items: stores ? [] : [healthy.object],
              metadata: { resourceVersion: "1" },
            })
          );
          return;
        }
        urls.push(url);
        watches.push(response);
        if (watches.length === 2) {
          second.resolve(true);
        }
        response.writeHead(answer.status ?? 200, {
          "content-type": "application/json",
        });
        response.flushHeaders();
        for (const line of answer.lines) {
          response.write(`${encodeJson(line)}\n`);
        }
        if (answer.ends || answer.status !== undefined) {
          response.end();
        }
      });
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        resume(
          Effect.succeed({
            port: typeof address === "object" ? (address?.port ?? 0) : 0,
            retried: second.promise,
            server,
            urls,
            watches,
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

const feedFor = (port: number) =>
  Effect.map(
    Layer.build(
      ExternalSecretsState.layer.pipe(
        Layer.provide(
          makeKubernetesLive({ ...defaultPolicy, baseMs: 10, capMs: 10 })
        ),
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
      )
    ),
    (context) =>
      Stream.map(
        Context.get(context, ExternalSecretsState).changes,
        ({ secrets }) => secrets
      )
  );

// The clock never advances under it.effect, so nothing that waits on a timer
// can be what makes this live.
it.effect(
  "a quiet healthy watch is live at the end of its initial events",
  () =>
    Effect.gen(function* () {
      const api = yield* fakeApi({ lines: [healthy, endOfInitial] });
      const changes = yield* feedFor(api.port);
      const live = yield* changes.pipe(
        Stream.filter(({ status }) => status === "live"),
        Stream.runHead,
        Effect.flatMap(Effect.fromOption)
      );
      assert.deepEqual(
        live.rows.map((row) => row.name),
        ["healthy"]
      );
      const query = new URL(api.urls[0] ?? "", "http://fixture").searchParams;
      assert.equal(query.get("sendInitialEvents"), "true");
      assert.equal(query.get("allowWatchBookmarks"), "true");
      assert.equal(query.get("resourceVersionMatch"), "NotOlderThan");
    })
);

const nameless = { object: { metadata: { uid: "u" } }, type: "ADDED" };
const folds = [
  ["holds every change sent before the end", [healthy, failed], "failed"],
  ["holds one row for a nameless object", [nameless, nameless], "unknown"],
] as const;

for (const [how, lines, condition] of folds) {
  it.live(`the first live reading ${how}`, () =>
    Effect.gen(function* () {
      const api = yield* fakeApi({ lines: [...lines, endOfInitial] });
      const changes = yield* feedFor(api.port);
      const live = yield* changes.pipe(
        Stream.filter(({ status }) => status === "live"),
        Stream.runHead,
        Effect.flatMap(Effect.fromOption)
      );
      assert.deepEqual(
        live.rows.map((row) => row.condition),
        [condition]
      );
    })
  );
}

it.live("a watch that expires at 780 ms is never live", () =>
  Effect.gen(function* () {
    const api = yield* fakeApi({ lines: [healthy] });
    const changes = yield* feedFor(api.port);
    const seen: string[] = [];
    yield* Effect.forkScoped(
      Stream.runForEach(changes, ({ status }) =>
        Effect.sync(() => {
          seen.push(status);
        })
      )
    );
    yield* Effect.sleep("780 millis");
    api.watches[0]?.end(`${encodeJson(expired)}\n`);
    yield* Effect.promise(() => api.retried);
    assert.notInclude(seen, "live");
  })
);

// Each way a server can refuse or disregard WatchList.
const unsupported: readonly (readonly [string, Answer, string])[] = [
  ["answers 400", { lines: [], status: 400 }, "reconnecting"],
  ["answers 403", { lines: [], status: 403 }, "permission-denied"],
  ["answers 410", { lines: [], status: 410 }, "reconnecting"],
  ["answers 422", { lines: [], status: 422 }, "reconnecting"],
  ["sends an error line", { lines: [expired] }, "reconnecting"],
  ["closes early", { ends: true, lines: [healthy] }, "reconnecting"],
  [
    "ends the initial events without a resourceVersion",
    { lines: [healthy, unversioned({}), failed] },
    "reconnecting",
  ],
  [
    "ends the initial events with an empty resourceVersion",
    { lines: [unversioned({ resourceVersion: "" })] },
    "reconnecting",
  ],
  [
    "changes a failing object's uid during the initial events",
    {
      lines: [
        failed,
        {
          ...healthy,
          object: {
            ...healthy.object,
            metadata: { ...healthy.object.metadata, uid: "another" },
          },
          type: "MODIFIED",
        },
        endOfInitial,
      ],
    },
    "reconnecting",
  ],
  [
    "ignores it, then closes",
    { ends: true, lines: [healthy, bookmark({}), failed] },
    "reconnecting",
  ],
];

for (const [how, answer, expected] of unsupported) {
  it.live(`a server that ${how} never makes the feed live`, () =>
    Effect.gen(function* () {
      const api = yield* fakeApi(answer);
      const changes = yield* feedFor(api.port);
      const seen: string[] = [];
      yield* changes.pipe(
        Stream.runForEach(({ rows, status }) =>
          Effect.sync(() => {
            seen.push(status);
            assert.equal(rows.length, 0);
          })
        ),
        Effect.timeoutOption("300 millis")
      );
      assert.isAtLeast(api.watches.length, 2);
      assert.notInclude(seen, "live");
      assert.equal(seen.at(-1), expected);
    })
  );
}

it.live(
  "a server that ignores it and stays open is abandoned, never live",
  () =>
    Effect.gen(function* () {
      const api = yield* fakeApi({ lines: [healthy, bookmark({})] });
      const changes = yield* feedFor(api.port);
      const seen: string[] = [];
      yield* Effect.forkScoped(
        Stream.runForEach(changes, ({ status }) =>
          Effect.sync(() => {
            seen.push(status);
          })
        )
      );
      yield* Effect.promise(() => api.retried);
      assert.notInclude(seen, "live");
    }),
  15_000
);
