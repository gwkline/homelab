import { createServer } from "node:http";
import type { Server } from "node:http";

import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import { CredentialSync } from "@homelab/api/external-secrets";
import { externalSecretSpec } from "@homelab/k8s/kinds/external-secrets";
import { makeKubernetesLive } from "@homelab/k8s/live";
import { defaultPolicy } from "@homelab/k8s/reconnect";
import { ConfigProvider, Context, Effect, Layer, Schema, Stream } from "effect";
import { FetchHttpClient } from "effect/http";
import { assert, it as test } from "vitest";

import { credentialSyncOf, ExternalSecretsState } from "./external-secrets.ts";

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const accepts = Schema.is(CredentialSync);

const metadata = (name: string) => ({
  name,
  namespace: "synthetic",
  uid: name,
});
const failed = {
  metadata: metadata("first"),
  status: { conditions: [{ status: "False", type: "Ready" }] },
};
const marker = "canary-suffix";

const aggregateOf = (objects: readonly unknown[]) =>
  Effect.map(
    Effect.forEach(objects, (object) => externalSecretSpec.decode(object)),
    (rows) =>
      credentialSyncOf({
        secrets: {
          lastUpdatedAt: "2026-12-02T00:00:00.000Z",
          rows,
          status: "live",
        },
        stores: { lastUpdatedAt: null, rows: [], status: "live" },
      })
  );

it.effect("an undecodable ExternalSecret counts as not reported", () =>
  Effect.gen(function* () {
    const malformed = [
      { metadata: metadata("second"), status: { conditions: "broken" } },
      { metadata: { name: 7 } },
      null,
    ];
    const aggregate = yield* aggregateOf([failed, ...malformed]);
    assert.equal(aggregate.observed, 4);
    assert.equal(aggregate.failing, 1);
    assert.equal(aggregate.unknown, 3);
  })
);

it.effect("a refresh time cannot carry text to the browser", () =>
  Effect.gen(function* () {
    const aggregate = yield* aggregateOf([
      {
        ...failed,
        status: {
          ...failed.status,
          refreshTime: `Tue, 01 Dec 2026 00:00:00 GMT (${marker})`,
        },
      },
    ]);
    assert.isNull(aggregate.lastSuccessAt);
    assert.notInclude(encodeJson(aggregate), marker);
    const distant = yield* aggregateOf([
      {
        ...failed,
        status: { ...failed.status, refreshTime: "+010000-01-01T00:00:00Z" },
      },
    ]);
    assert.isNull(distant.lastSuccessAt);
    const impossible = yield* aggregateOf([
      {
        ...failed,
        status: { ...failed.status, refreshTime: "2026-02-30T00:00:00Z" },
      },
    ]);
    assert.isNull(impossible.lastSuccessAt);
    for (const [refreshTime, expected] of [
      ["30 Feb 2026 00:00:00 GMT", null],
      ["2026-12-01", null],
      ["2026-02-28T25:00:00Z", null],
      ["2026-02-28T24:00:00Z", null],
      ["2026-02-28T23:60:00Z", null],
      ["2026-02-28T23:59:60Z", null],
      ["2026-02-28T23:00:00+24:00", null],
      ["2026-02-28T23:59:59Z", "2026-02-28T23:59:59.000Z"],
      ["2026-12-01T02:00:00+02:00", "2026-12-01T00:00:00.000Z"],
      ["2026-12-01T00:00:00.123456Z", "2026-12-01T00:00:00.123Z"],
    ] as const) {
      const read = yield* aggregateOf([
        { ...failed, status: { ...failed.status, refreshTime } },
      ]);
      assert.equal(read.lastSuccessAt, expected, refreshTime);
    }
  })
);

test("the aggregate schema rejects impossible counts and free text", () => {
  const valid = {
    failing: 1,
    lastSuccessAt: null,
    lastUpdatedAt: "2026-12-02T00:00:00.000Z",
    observed: 2,
    reasons: [{ count: 1, reason: null }],
    status: "live",
    unknown: 1,
  };
  assert.isTrue(accepts(valid));
  for (const change of [
    { failing: -1, reasons: [] },
    { observed: -1 },
    { unknown: -1 },
    { unknown: 2 },
    { reasons: [] },
    { reasons: [{ count: 0, reason: null }] },
    { lastUpdatedAt: null },
    { lastUpdatedAt: `2026-12-02T00:00:00.000Z (${marker})` },
    { lastSuccessAt: marker },
    { lastUpdatedAt: "2026-02-30T00:00:00.000Z" },
    { lastSuccessAt: "2026-04-31T00:00:00.000Z" },
  ]) {
    assert.isFalse(accepts({ ...valid, ...change }), encodeJson(change));
  }
});

// A list that succeeds beside a watch the role is refused.
const refusedWatch = (watches: { count: number }) =>
  Effect.acquireRelease(
    Effect.callback<{ port: number; server: Server }>((resume) => {
      const server = createServer((request, response) => {
        if (request.url?.includes("watch=true")) {
          watches.count += 1;
          response.writeHead(403).end("{}");
          return;
        }
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          encodeJson({ items: [], metadata: { resourceVersion: "1" } })
        );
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

it.live("a refused watch reads as denied and never as live", () =>
  Effect.gen(function* () {
    const watches = { count: 0 };
    const { port } = yield* refusedWatch(watches);
    const context = yield* Layer.build(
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
    );
    const seen: string[] = [];
    yield* Context.get(context, ExternalSecretsState).changes.pipe(
      Stream.runForEach(({ secrets }) =>
        Effect.sync(() => {
          seen.push(secrets.status);
        })
      ),
      Effect.timeoutOption("2500 millis")
    );
    assert.isAtLeast(watches.count, 2);
    assert.notInclude(seen, "live");
    assert.equal(seen.at(-1), "permission-denied");
    assert.notInclude(
      seen.slice(seen.indexOf("permission-denied")),
      "reconnecting"
    );
  })
);
