import { Effect, FileSystem, Layer } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import { callerAuth, tailnetCallerFrom } from "./caller.ts";

// Tailscale Ingress replaces client-supplied Tailscale-User-* headers with
// WhoIs identity. Gate every WebSocket upgrade before route matching: this
// covers the RPC endpoint even when the router normalizes its URL, and cannot
// accidentally turn a second upgrade route into an unauthenticated RPC path.
// Ordinary HTTP routes (including health and static assets) are unaffected.
export const tailnetHandshakeAuth = Layer.unwrap(
  Effect.gen(function* () {
    const auth = yield* callerAuth;
    const fs = yield* FileSystem.FileSystem;
    return HttpRouter.use((router) =>
      router.addGlobalMiddleware((next) =>
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          const { upgrade } = request.headers;
          if (
            !upgrade
              ?.split(",")
              .some((protocol) => protocol.trim().toLowerCase() === "websocket")
          ) {
            return yield* next;
          }
          return yield* tailnetCallerFrom(auth, request.headers).pipe(
            Effect.provideService(FileSystem.FileSystem, fs),
            Effect.flatMap(() => next),
            Effect.catchTag("Unauthorized", () =>
              Effect.succeed(
                HttpServerResponse.text("Unauthorized", { status: 403 })
              )
            )
          );
        })
      )
    );
  })
);
