// The owner gate for the manual travel page. The server holds no travel data.
import { Config, Effect, Layer } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";

import { callerAuth, isPersonalOwner } from "../auth/caller.ts";

const headers = {
  "cache-control": "no-store, private",
  "x-content-type-options": "nosniff",
};

export const personalTravelRoutes = Layer.unwrap(
  Effect.gen(function* () {
    const auth = yield* callerAuth;
    // Unset means disabled: no caller is the owner.
    const owner = yield* Config.String("CONSOLE_PERSONAL_OWNER").pipe(
      Config.withDefault("")
    );
    return HttpRouter.use(
      Effect.fnUntraced(function* (router) {
        yield* router.add("GET", "/api/personal-travel/access", (request) =>
          isPersonalOwner(auth, request.headers, owner).pipe(
            Effect.map((allowed) =>
              allowed
                ? HttpServerResponse.jsonUnsafe(
                    { state: "manual" },
                    { headers }
                  )
                : HttpServerResponse.empty({ headers, status: 403 })
            )
          )
        );
      })
    );
  })
);
