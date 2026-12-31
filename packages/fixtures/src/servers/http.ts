// The plumbing every fixture server shares: one Node HTTP server on an
// ephemeral port, serving an HttpRouter app, exposing the base URL the
// real clients get pointed at. The same machinery the console server
// runs on, so dev and integration tests exercise the real wire path.
import { createServer } from "node:http";

import { NodeHttpServer } from "@effect/platform-node";
import { Context, Effect, Exit, Layer, Scope, Stream } from "effect";
import { HttpRouter, HttpServer } from "effect/http";
import type { ServeError } from "effect/http/HttpServerError";

// One booted fixture server: where to reach it and how to stop it.
export interface FixtureServer {
  readonly baseUrl: string;
  readonly close: Effect.Effect<void>;
}

// Routes as HttpRouter.use builds them: no output, a requirement on
// the ambient router that HttpRouter.serve owns.
export type Routes = Layer.Layer<never, never, HttpRouter.HttpRouter>;

// Boots a router app on an ephemeral port. The scope stays open until
// close runs: holding it here is the point, since servers in a test
// outlive the layer-building that started them.
export const bootServer = (
  routes: Routes
): Effect.Effect<FixtureServer, ServeError> =>
  Effect.gen(function* () {
    const scope = yield* Scope.make();
    const server = Layer.provideMerge(
      HttpRouter.serve(routes),
      NodeHttpServer.layerServer(createServer, {
        gracefulShutdownTimeout: "1 second",
        port: 0,
      })
    );
    const context = yield* Layer.buildWithScope(server, scope);
    const http = Context.get(context, HttpServer.HttpServer);
    const { address } = http;
    // Port 0 asks for an ephemeral port, so the bound address is
    // always an internet socket, never a unix path.
    if (address._tag === "UnixPathAddress") {
      return yield* Effect.die(
        new Error("the fixture server bound a unix path")
      );
    }
    return {
      baseUrl: `http://127.0.0.1:${address.port}`,
      close: Scope.close(scope, Exit.void),
    };
  });

// A watch connection's initial events and then its honest quiet: every
// object, the bookmark that ends them, then nothing — a real API server's
// watch can sit silent for minutes, and the fold should stay live, not
// churn reconnects.
export const quietWatch = (
  items: readonly unknown[]
): Stream.Stream<Uint8Array> => {
  const lines = [
    ...items.map((object) => ({ object, type: "ADDED" })),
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
  const body = lines.map((line) => `${JSON.stringify(line)}\n`).join("");
  return Stream.concat(
    Stream.make(new TextEncoder().encode(body)),
    Stream.never
  );
};
