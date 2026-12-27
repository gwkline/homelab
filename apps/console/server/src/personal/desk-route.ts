// Owner-only, integration-free manual desk. No personal data on the server.
import { Config, Effect, Layer } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";

import { callerAuth, isPersonalOwner } from "../auth/caller.ts";

const privateHeaders = {
  "cache-control": "no-store, private",
  "content-security-policy":
    "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "x-content-type-options": "nosniff",
};

export const personalDeskRoutes = Layer.unwrap(
  Effect.gen(function* () {
    const auth = yield* callerAuth;
    const owner = yield* Config.String("CONSOLE_PERSONAL_OWNER").pipe(
      Config.withDefault("")
    );
    return HttpRouter.use(
      Effect.fnUntraced(function* (router) {
        yield* router.add("GET", "/api/personal-desk/access", (request) =>
          isPersonalOwner(auth, request.headers, owner).pipe(
            Effect.map((allowed) =>
              allowed
                ? HttpServerResponse.jsonUnsafe(
                    { state: "manual" },
                    { headers: privateHeaders }
                  )
                : HttpServerResponse.empty({
                    headers: privateHeaders,
                    status: 403,
                  })
            )
          )
        );
      })
    );
  })
);
