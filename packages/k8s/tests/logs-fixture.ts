import { createServer } from "node:http";
import type { Server } from "node:http";

import { NodeFileSystem } from "@effect/platform-node";
import type { Endpoint } from "@homelab/k8s/endpoint";
import type { Scope } from "effect";
import { Effect, FileSystem, Layer, Stream } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";

import { podLogs } from "../src/logs.ts";

export interface ScriptedConnection {
  readonly chunks?: readonly string[];
  readonly keepOpen?: boolean;
  readonly lines?: readonly string[];
  readonly status: number;
}

export interface FakeLogApi {
  readonly close: Effect.Effect<void>;
  readonly port: number;
  readonly requests: URL[];
  readonly streamClosed: Promise<void>;
}

export const startFakeLogApi = (
  connections: readonly ScriptedConnection[]
): Effect.Effect<FakeLogApi, never, Scope.Scope> =>
  Effect.suspend(() => {
    const requests: URL[] = [];
    // oxlint-disable-next-line consistent-function-scoping -- assigned by the Promise executor and used by the HTTP close callback.
    let streamClosedResolve: (() => void) | undefined;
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
        res.once("close", () => streamClosedResolve?.());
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

export const wireLine = (at: string, text: string): string => `${at} ${text}`;
export const at = (iso: string): number => new Date(iso).getTime();
// The test layer: the boundary needs an HTTP client and a filesystem even
// when the endpoint is anonymous. `stream` and `head` build the stream.
export const run = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.provide(
    effect,
    Layer.mergeAll(FetchHttpClient.layer, NodeFileSystem.layer)
  );

export const stream = (port: number, input: unknown) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const fs = yield* FileSystem.FileSystem;
    return Stream.provideService(
      podLogs(client, endpointAt(port), input),
      FileSystem.FileSystem,
      fs
    );
  });

export const collect = (port: number, input: unknown, count: number) =>
  Effect.flatMap(stream(port, input), (logs) =>
    Stream.runCollect(Stream.take(logs, count))
  );

export const head = (port: number, input: unknown) =>
  Effect.flatMap(stream(port, input), Stream.runHead);
