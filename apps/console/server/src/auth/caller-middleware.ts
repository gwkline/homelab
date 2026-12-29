// The RPC middleware that carries caller identity, for the first
// mutating rpc to declare. Split from caller.ts so each module owns one
// class, per the repo's lint rules.
import { Effect, FileSystem, Layer } from "effect";
import { RpcMiddleware } from "effect/rpc";

import type { CallerAuth } from "./caller.ts";
import { Caller, callerAuth, callerFrom } from "./caller.ts";
import { Unauthorized } from "./unauthorized.ts";

// The middleware a mutating rpc declares. Handlers below it read the
// caller from their context; the panel's per-call re-read lives on
// there, so credential rotation needs no restart. The auth directory
// and the tailnet trust resolve once when the layer builds.
export class CallerMiddleware extends RpcMiddleware.Service<
  CallerMiddleware,
  { provides: Caller; clientError: Unauthorized }
>()("console/Caller", { error: Unauthorized }) {}

export const CallerMiddlewareLive = Layer.effect(
  CallerMiddleware,
  Effect.gen(function* () {
    const auth: CallerAuth = yield* callerAuth;
    const fs = yield* FileSystem.FileSystem;
    return (effect, options) =>
      callerFrom(auth, options.headers).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.flatMap((caller) =>
          Effect.provideService(effect, Caller, caller)
        )
      );
  })
);
