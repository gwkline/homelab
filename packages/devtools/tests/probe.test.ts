import { createServer } from "node:http";

import { it } from "@effect/vitest";
import { Effect } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import { assert } from "vitest";

import { probeHealth } from "../src/probe.ts";

const startProbeServer = () =>
  Effect.acquireRelease(
    Effect.promise(
      () =>
        new Promise<{ close: () => void; port: number }>((resolve, reject) => {
          const server = createServer((request, response) => {
            if (request.url === "/ok") {
              response
                .writeHead(200, { "content-type": "text/plain" })
                .end("ok");
              return;
            }
            if (request.url === "/sick") {
              response.writeHead(503).end("down");
              return;
            }
            response.writeHead(404).end("no");
          });
          server.once("error", reject);
          server.listen(0, "127.0.0.1", () => {
            const address = server.address();
            const port =
              typeof address === "object" && address !== null
                ? address.port
                : 0;
            resolve({
              close: () => {
                server.close();
              },
              port,
            });
          });
        })
    ),
    (server) => Effect.sync(() => server.close())
  );

it.live("an answer under 400 is a healthy probe", () =>
  Effect.gen(function* () {
    const server = yield* startProbeServer();
    const probe = yield* probeHealth(
      yield* HttpClient.HttpClient,
      `http://127.0.0.1:${server.port}/ok`,
      2000
    );
    assert.deepEqual(probe, { kind: "ok", status: 200 });
  }).pipe(Effect.provide(FetchHttpClient.layer))
);

it.live("an HTTP refusal carries its status", () =>
  Effect.gen(function* () {
    const server = yield* startProbeServer();
    const probe = yield* probeHealth(
      yield* HttpClient.HttpClient,
      `http://127.0.0.1:${server.port}/sick`,
      2000
    );
    assert.deepEqual(probe, { kind: "http-error", status: 503 });
  }).pipe(Effect.provide(FetchHttpClient.layer))
);

it.live("an unreachable probe is a network result, never a failure", () =>
  Effect.gen(function* () {
    const probe = yield* probeHealth(
      yield* HttpClient.HttpClient,
      "http://127.0.0.1:1/",
      2000
    );
    assert.equal(probe.kind, "network");
  }).pipe(Effect.provide(FetchHttpClient.layer))
);
