import { createServer } from "node:http";
import type { Server } from "node:http";

import { Effect } from "effect";
import type { Scope } from "effect";

// slop: fake-server fixture machinery, not client code
const delayResponse = setTimeout;

export interface FakeCall {
  readonly authorization: string | null;
  readonly body: string;
  readonly method: string;
  readonly url: string;
}

export interface FakeRoute {
  readonly body: unknown;
  readonly delayMs?: number;
  readonly method: string;
  readonly status: number;
  readonly url: string;
}

export interface FakeKnowledge {
  readonly calls: FakeCall[];
  readonly close: Effect.Effect<void>;
  readonly port: number;
}

const authorizationOf = (
  value: string | string[] | undefined
): string | null => (typeof value === "string" ? value : null);

// An in-process knowledge API: real sockets, real headers, exact routes.
// The tests assert what arrived on the wire, never what the client meant.
export const startFakeKnowledge = (
  routes: readonly FakeRoute[]
): Effect.Effect<FakeKnowledge, never, Scope.Scope> =>
  Effect.suspend(() => {
    const calls: FakeCall[] = [];
    const server: Server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => {
        chunks.push(chunk);
      });
      request.on("end", () => {
        const method = request.method ?? "GET";
        const url = request.url ?? "";
        const body = Buffer.concat(chunks).toString("utf-8");
        calls.push({
          authorization: authorizationOf(request.headers.authorization),
          body,
          method,
          url,
        });
        const route = routes.find(
          (candidate) => candidate.method === method && candidate.url === url
        );
        if (route === undefined) {
          response.writeHead(404, { "content-type": "application/json" }).end(
            JSON.stringify({
              error: { code: "not_found", message: "no route", runId: null },
            })
          );
          return;
        }
        delayResponse(() => {
          response
            .writeHead(route.status, { "content-type": "application/json" })
            .end(JSON.stringify(route.body));
        }, route.delayMs ?? 0);
      });
    });
    return Effect.acquireRelease(
      Effect.promise(
        () =>
          new Promise<FakeKnowledge>((resolve, reject) => {
            server.once("error", reject);
            server.listen(0, "127.0.0.1", () => {
              const address = server.address();
              const port =
                typeof address === "object" && address !== null
                  ? address.port
                  : 0;
              resolve({
                calls,
                close: Effect.promise(
                  () => new Promise<void>((done) => server.close(() => done()))
                ),
                port,
              });
            });
          })
      ),
      (api) => api.close
    );
  });
