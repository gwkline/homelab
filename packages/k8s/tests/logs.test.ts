// The pod log follow stream against a real socket: the fake API streams
// lines, hangs up, and answers 403; the tests pin options, decode, reconnect
// from the last line, and the refusal that fails through.
import { createServer } from "node:http";
import type { Server } from "node:http";

import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import type { Endpoint } from "@homelab/k8s/endpoint";
import type { ReconnectPolicy } from "@homelab/k8s/reconnect";
import type { Scope } from "effect";
import { Effect, FileSystem, Layer, Stream } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import { assert } from "vitest";

import { podLogs } from "../src/logs.ts";
import type { PodLogOptions } from "../src/logs.ts";

interface ScriptedConnection {
  readonly lines?: readonly string[];
  readonly status: number;
}

interface FakeLogApi {
  readonly close: Effect.Effect<void>;
  readonly port: number;
  readonly requests: URL[];
}

// Fast enough to keep the reconnect tests quick; the sequence is what matters.
const fastPolicy: ReconnectPolicy = {
  baseMs: 5,
  capMs: 10,
  resetAfterMs: 1000,
};

const startFakeLogApi = (
  connections: readonly ScriptedConnection[]
): Effect.Effect<FakeLogApi, never, Scope.Scope> =>
  Effect.suspend(() => {
    const requests: URL[] = [];
    let index = 0;
    const server: Server = createServer((req, res) => {
      requests.push(new URL(req.url ?? "/", "http://fixture"));
      const script = connections[Math.min(index, connections.length - 1)];
      index += 1;
      if (script === undefined) {
        res.writeHead(500).end("{}");
        return;
      }
      if (script.status !== 200) {
        res
          .writeHead(script.status, { "content-type": "application/json" })
          .end("{}");
        return;
      }
      res.writeHead(200, { "content-type": "text/plain" });
      for (const line of script.lines ?? []) {
        res.write(`${line}\n`);
      }
      res.end();
    });
    return Effect.acquireRelease(
      Effect.promise(
        () =>
          new Promise<FakeLogApi>((resolve, reject) => {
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
              });
            });
          })
      ),
      (api) => api.close
    );
  });

const endpointAt = (port: number): Endpoint => ({
  base: `http://127.0.0.1:${port}`,
  mode: "override",
  staticToken: "",
  tokenFile: null,
});

const wireLine = (at: string, text: string): string => `${at} ${text}`;
const at = (iso: string): number => new Date(iso).getTime();
// The test layer: the boundary needs an HTTP client and a filesystem even
// when the endpoint is anonymous. `stream` and `head` build the stream.
const run = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.provide(
    effect,
    Layer.mergeAll(FetchHttpClient.layer, NodeFileSystem.layer)
  );

const stream = (port: number, input: unknown, policy?: ReconnectPolicy) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const fs = yield* FileSystem.FileSystem;
    return Stream.provideService(
      podLogs(client, endpointAt(port), input, undefined, policy),
      FileSystem.FileSystem,
      fs
    );
  });

const collect = (
  port: number,
  input: unknown,
  count: number,
  policy?: ReconnectPolicy
) =>
  Effect.flatMap(stream(port, input, policy), (logs) =>
    Stream.runCollect(Stream.take(logs, count))
  );

const head = (port: number, input: unknown, policy?: ReconnectPolicy) =>
  Effect.flatMap(stream(port, input, policy), Stream.runHead);
it.live(
  "the follow stream honours container, since and tail and decodes lines",
  () =>
    run(
      Effect.gen(function* () {
        const api = yield* startFakeLogApi([
          {
            lines: [
              wireLine("2026-12-09T10:00:00.000Z", "first"),
              wireLine("2026-12-09T10:00:01.123456789Z", "second"),
            ],
            status: 200,
          },
        ]);
        const options: PodLogOptions = {
          container: "app",
          namespace: "agents",
          pod: "console",
          sinceSeconds: 300,
          tailLines: 50,
        };
        const collected = [...(yield* collect(api.port, options, 2))];
        assert.deepEqual(
          collected.map((line) => line.line),
          ["first", "second"]
        );
        assert.deepEqual(collected[0]?.labels, {
          container: "app",
          namespace: "agents",
          pod: "console",
        });
        assert.equal(collected[1]?.at, at("2026-12-09T10:00:01.123Z"));

        const request = api.requests.at(0);
        if (request === undefined) {
          assert.fail("the follow request never arrived");
        }
        assert.equal(
          request.pathname,
          "/api/v1/namespaces/agents/pods/console/log"
        );
        assert.equal(request.searchParams.get("follow"), "true");
        assert.equal(request.searchParams.get("timestamps"), "true");
        assert.equal(request.searchParams.get("container"), "app");
        assert.equal(request.searchParams.get("sinceSeconds"), "300");
        assert.equal(request.searchParams.get("tailLines"), "50");
        yield* api.close;
      })
    )
);

it.live("absent options stay absent on the wire", () =>
  run(
    Effect.gen(function* () {
      const api = yield* startFakeLogApi([
        {
          lines: [wireLine("2026-12-09T10:00:00.000Z", "only")],
          status: 200,
        },
      ]);
      const collected = [
        ...(yield* collect(
          api.port,
          { namespace: "sandbox", pod: "worker" },
          1
        )),
      ];
      assert.deepEqual(
        collected.map((line) => line.line),
        ["only"]
      );
      const request = api.requests.at(0);
      if (request === undefined) {
        assert.fail("the follow request never arrived");
      }
      assert.isFalse(request.searchParams.has("container"));
      assert.isFalse(request.searchParams.has("sinceSeconds"));
      assert.isFalse(request.searchParams.has("tailLines"));
      assert.deepEqual(collected[0]?.labels, {
        namespace: "sandbox",
        pod: "worker",
      });
      yield* api.close;
    })
  )
);

it.live("a dropped stream reconnects and resumes from the last line", () =>
  run(
    Effect.gen(function* () {
      const api = yield* startFakeLogApi([
        {
          lines: [wireLine("2026-12-09T10:00:00.000Z", "one")],
          status: 200,
        },
        {
          lines: [wireLine("2026-12-09T10:00:05.000Z", "two")],
          status: 200,
        },
      ]);
      const collected = [
        ...(yield* collect(
          api.port,
          {
            container: "app",
            namespace: "agents",
            pod: "console",
            tailLines: 50,
          },
          2,
          fastPolicy
        )),
      ];
      assert.deepEqual(
        collected.map((line) => line.line),
        ["one", "two"]
      );
      const reconnect = api.requests.at(1);
      if (reconnect === undefined) {
        assert.fail("the stream never reconnected");
      }
      assert.equal(
        reconnect.searchParams.get("sinceTime"),
        "2026-12-09T10:00:00.000Z"
      );
      assert.equal(reconnect.searchParams.get("container"), "app");
      assert.isFalse(
        reconnect.searchParams.has("tailLines"),
        "the reconnect must not replay the tail"
      );
      yield* api.close;
    })
  )
);

it.live("a permission refusal fails through instead of retrying", () =>
  run(
    Effect.gen(function* () {
      const api = yield* startFakeLogApi([{ status: 403 }]);
      const error = yield* Effect.flip(
        head(api.port, { namespace: "agents", pod: "console" }, fastPolicy)
      );
      assert.equal(error.kind, "watch");
      assert.equal(error.status, 403);
      assert.include(error.message, "403");
      assert.equal(api.requests.length, 1, "a refusal is never retried");
      yield* api.close;
    })
  )
);

it.live("an impossible tail or since is a typed issue before any request", () =>
  run(
    Effect.gen(function* () {
      const api = yield* startFakeLogApi([{ status: 200 }]);
      for (const options of [
        { namespace: "agents", pod: "console", tailLines: -1 },
        { namespace: "agents", pod: "console", sinceSeconds: -5 },
      ]) {
        const error = yield* Effect.flip(head(api.port, options));
        assert.equal(error.kind, "decode");
        assert.include(error.message, "options");
      }
      assert.equal(
        api.requests.length,
        0,
        "invalid options never reach the API"
      );
      yield* api.close;
    })
  )
);
