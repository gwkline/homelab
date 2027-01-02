import { executorHealthPath } from "@homelab/api/executor-health";
import { Clock, Config, Effect, Layer, Redacted } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";

import { callerAuth, isPersonalOwner } from "../auth/caller.ts";
import { makeExecutorHealth } from "./health.ts";

const privateHeaders = {
  "cache-control": "no-store, private",
  "content-security-policy":
    "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "x-content-type-options": "nosniff",
};

export const executorHealthRoutes = (
  fetcher?: typeof fetch,
  now = Clock.currentTimeMillis
) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const auth = yield* callerAuth;
      const owner = yield* Config.String("CONSOLE_PERSONAL_OWNER").pipe(
        Config.withDefault("")
      );
      const enabled = yield* Config.Boolean(
        "CONSOLE_EXECUTOR_HEALTH_ENABLED"
      ).pipe(Config.withDefault(false));
      const token = enabled
        ? yield* Config.Redacted("CONSOLE_EXECUTOR_TOKEN").pipe(
            Config.withDefault(Redacted.make(""))
          )
        : Redacted.make("");
      const opts = yield* Config.all({
        dashboardUrl: Config.String("CONSOLE_EXECUTOR_DASHBOARD_URL").pipe(
          Config.withDefault("")
        ),
        org: Config.String("CONSOLE_EXECUTOR_ORG").pipe(Config.withDefault("")),
        tailnetName: Config.String("CONSOLE_TAILNET_NAME").pipe(
          Config.withDefault("")
        ),
        url: Config.String("CONSOLE_EXECUTOR_URL").pipe(Config.withDefault("")),
      });
      const check = yield* makeExecutorHealth(
        { ...opts, enabled, token: Redacted.value(token) },
        fetcher,
        now
      );
      return HttpRouter.use(
        Effect.fnUntraced(function* (router) {
          yield* router.add(
            "GET",
            executorHealthPath,
            Effect.fnUntraced(function* (request) {
              if (!(yield* isPersonalOwner(auth, request.headers, owner))) {
                return HttpServerResponse.empty({
                  headers: privateHeaders,
                  status: 403,
                });
              }
              const health = yield* check;
              return HttpServerResponse.jsonUnsafe(health, {
                headers: privateHeaders,
              });
            })
          );
        })
      );
    })
  );
