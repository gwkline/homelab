// slop: single synthetic socket harness covers bounded stream edge cases
// The pod log follow stream against a real socket: the fake API streams
// lines, hangs up, and answers 403; the tests pin options, decode, reconnect
// from the last line, and the refusal that fails through.
import { createServer } from "node:http";
import type { Server } from "node:http";

import { NodeFileSystem } from "@effect/platform-node";
import { it } from "@effect/vitest";
import type { Endpoint } from "@homelab/k8s/endpoint";
import type { Scope } from "effect";
import { Effect, FileSystem, Layer, Option, Stream } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import { assert } from "vitest";

import { podLogs } from "../src/logs.ts";
import type { PodLogOptions } from "../src/logs.ts";

interface ScriptedConnection {
  readonly chunks?: readonly string[];
  readonly keepOpen?: boolean;
  readonly lines?: readonly string[];
  readonly status: number;
}

interface FakeLogApi {
  readonly close: Effect.Effect<void>;
  readonly port: number;
  readonly requests: URL[];
  readonly streamClosed: Promise<void>;
}

const startFakeLogApi = (
  connections: readonly ScriptedConnection[]
): Effect.Effect<FakeLogApi, never, Scope.Scope> =>
  Effect.suspend(() => {
    const requests: URL[] = [];
    // oxlint-disable-next-line consistent-function-scoping -- assigned by the Promise executor and used by the HTTP close callback.
    let streamClosedResolve = () => {};
    const streamClosed = new Promise<void>((resolve) => {
      streamClosedResolve = resolve;
    });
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
      if (script.chunks === undefined) {
        for (const line of script.lines ?? []) {
          res.write(`${line}\n`);
        }
      } else {
        for (const chunk of script.chunks) {
          res.write(chunk);
        }
      }
      if (script.keepOpen === true) {
        res.once("close", streamClosedResolve);
      } else {
        res.end();
      }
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
                streamClosed,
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

const stream = (port: number, input: unknown) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const fs = yield* FileSystem.FileSystem;
    return Stream.provideService(
      podLogs(client, endpointAt(port), input),
      FileSystem.FileSystem,
      fs
    );
  });

const collect = (port: number, input: unknown, count: number) =>
  Effect.flatMap(stream(port, input), (logs) =>
    Stream.runCollect(Stream.take(logs, count))
  );

const head = (port: number, input: unknown) =>
  Effect.flatMap(stream(port, input), Stream.runHead);
it.live("the follow stream honours container and tail and decodes lines", () =>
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
        follow: true,
        previous: false,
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
      assert.equal(request.searchParams.get("tailLines"), "50");
      yield* api.close;
    })
  )
);

it.live("rejects requests without fixed container, tail and mode", () =>
  run(
    Effect.gen(function* () {
      const api = yield* startFakeLogApi([
        {
          lines: [wireLine("2026-12-09T10:00:00.000Z", "only")],
          status: 200,
        },
      ]);
      const result = yield* Effect.exit(
        head(api.port, { namespace: "sandbox", pod: "worker" })
      );
      assert.equal(result._tag, "Failure");
      assert.equal(api.requests.length, 0);
      yield* api.close;
    })
  )
);

it.live("redacts sensitive values split across transport chunks", () =>
  run(
    Effect.gen(function* () {
      const api = yield* startFakeLogApi([
        {
          chunks: [
            wireLine("2026-12-09T10:00:00.000Z", 'password":"synthetic-'),
            'credential" url=https://service.invalid/path?token=synthetic',
            "-secret\n",
          ],
          status: 200,
        },
      ]);
      const result = yield* head(api.port, {
        container: "app",
        follow: false,
        namespace: "agents",
        pod: "console",
        previous: false,
        tailLines: 50,
      });
      const line = Option.getOrNull(result);
      assert.isNotNull(line);
      assert.notInclude(line?.line ?? "", "synthetic-credential");
      assert.notInclude(line?.line ?? "", "service.invalid");
      assert.include(line?.line ?? "", "redacted");
      const request = api.requests.at(0);
      assert.equal(request?.searchParams.get("follow"), "false");
      assert.equal(request?.searchParams.get("tailLines"), "50");
      yield* api.close;
    })
  )
);

it.live(
  "cancels the upstream request when the consumer closes its stream",
  () =>
    run(
      Effect.gen(function* () {
        const api = yield* startFakeLogApi([
          {
            keepOpen: true,
            lines: [
              wireLine("2026-12-09T10:00:00.000Z", "synthetic stream line"),
            ],
            status: 200,
          },
        ]);
        const logs = yield* stream(api.port, {
          container: "app",
          follow: true,
          namespace: "agents",
          pod: "console",
          previous: false,
          tailLines: 50,
        });
        const consumed = yield* Stream.runCollect(Stream.take(logs, 1));
        assert.lengthOf(consumed, 1);
        yield* Effect.promise(() => api.streamClosed);
        assert.equal(api.requests.length, 1);
        yield* api.close;
      })
    )
);

it.live("caps delivered log lines before projection", () =>
  run(
    Effect.gen(function* () {
      const api = yield* startFakeLogApi([
        {
          lines: [wireLine("2026-12-09T10:00:00.000Z", "x".repeat(600_000))],
          status: 200,
        },
      ]);
      const result = yield* head(api.port, {
        container: "app",
        follow: false,
        namespace: "agents",
        pod: "console",
        previous: false,
        tailLines: 50,
      });
      const line = Option.getOrNull(result);
      assert.isNotNull(line);
      assert.isAtMost(line?.line.length ?? 0, 2048);
      yield* api.close;
    })
  )
);

it.live("stops a single request at its fixed line cap", () =>
  run(
    Effect.gen(function* () {
      const api = yield* startFakeLogApi([
        {
          lines: Array.from({ length: 225 }, (_, index) =>
            wireLine(
              `2026-12-09T10:${String(Math.floor(index / 60)).padStart(2, "0")}:${String(index % 60).padStart(2, "0")}.000Z`,
              `synthetic ${index}`
            )
          ),
          status: 200,
        },
      ]);
      const lines = yield* collect(
        api.port,
        {
          container: "app",
          follow: false,
          namespace: "agents",
          pod: "console",
          previous: false,
          tailLines: 200,
        },
        250
      );
      assert.lengthOf(lines, 200);
      assert.equal(api.requests.length, 1);
      yield* api.close;
    })
  )
);

it.live("requests previous container logs with fixed bounded options", () =>
  run(
    Effect.gen(function* () {
      const api = yield* startFakeLogApi([
        {
          lines: [wireLine("2026-12-09T10:00:00.000Z", "synthetic line")],
          status: 200,
        },
      ]);
      yield* collect(
        api.port,
        {
          container: "app",
          follow: false,
          namespace: "agents",
          pod: "console",
          previous: true,
          tailLines: 200,
        },
        1
      );
      const request = api.requests.at(0);
      assert.equal(request?.searchParams.get("previous"), "true");
      assert.equal(request?.searchParams.get("tailLines"), "200");
      yield* api.close;
    })
  )
);

it.live(
  "rejects unbounded or path-like log options before opening a request",
  () =>
    run(
      Effect.gen(function* () {
        const api = yield* startFakeLogApi([]);
        const result = yield* Effect.exit(
          head(api.port, {
            container: "../../other",
            follow: false,
            namespace: "agents",
            pod: "console",
            previous: false,
            tailLines: 5000,
          })
        );
        assert.equal(result._tag, "Failure");
        assert.equal(api.requests.length, 0);
        yield* api.close;
      })
    )
);

it.live("a dropped follow stream fails through without retrying", () =>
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
      const error = yield* Effect.flip(
        collect(
          api.port,
          {
            container: "app",
            follow: true,
            namespace: "agents",
            pod: "console",
            previous: false,
            tailLines: 50,
          },
          2
        )
      );
      assert.equal(error.kind, "watch");
      assert.equal(api.requests.length, 1, "a bounded stream is not retried");
      assert.equal(api.requests[0]?.searchParams.get("tailLines"), "50");
      yield* api.close;
    })
  )
);

it.live("a permission refusal fails through instead of retrying", () =>
  run(
    Effect.gen(function* () {
      const api = yield* startFakeLogApi([{ status: 403 }]);
      const error = yield* Effect.flip(
        head(api.port, {
          container: "app",
          follow: false,
          namespace: "agents",
          pod: "console",
          previous: false,
          tailLines: 50,
        })
      );
      assert.equal(error.kind, "watch");
      assert.equal(error.status, 403);
      assert.include(error.message, "403");
      assert.equal(api.requests.length, 1, "a refusal is never retried");
      yield* api.close;
    })
  )
);

it.live("an impossible tail is a typed issue before any request", () =>
  run(
    Effect.gen(function* () {
      const api = yield* startFakeLogApi([{ status: 200 }]);
      for (const options of [
        {
          container: "app",
          follow: false,
          namespace: "agents",
          pod: "console",
          previous: false,
          tailLines: -1,
        },
        {
          container: "app",
          follow: false,
          namespace: "agents",
          pod: "console",
          previous: false,
          tailLines: 201,
        },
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
