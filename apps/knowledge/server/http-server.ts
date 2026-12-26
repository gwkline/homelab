import { createServer } from "node:http";

import { NodeHttpServer } from "@effect/platform-node";
import { Effect, Exit, Layer, Scope } from "effect";
import { HttpRouter } from "effect/http";

// Kubernetes sends SIGKILL 30s after SIGTERM.
export const SHUTDOWN_DEADLINE_MS = 25_000;

type HttpServices = Layer.Success<typeof NodeHttpServer.layerHttpServices>;

export const startHttpServer = <A, E>(
  routes: Layer.Layer<A, E, HttpRouter.HttpRouter | HttpServices>,
  port: number
) =>
  Effect.gen(function* start() {
    const scope = yield* Scope.make();
    const server = HttpRouter.serve(routes, {
      disableListenLog: true,
      disableLogger: true,
    }).pipe(
      Layer.provide(
        NodeHttpServer.layer(createServer, {
          gracefulShutdownTimeout: SHUTDOWN_DEADLINE_MS,
          port,
        })
      )
    );
    yield* Layer.buildWithScope(server, scope).pipe(
      Effect.onError((cause) => Scope.close(scope, Exit.failCause(cause)))
    );
    return Scope.close(scope, Exit.void);
  });
