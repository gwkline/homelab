import { Clock, Config, Effect, Layer } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
import type { HttpServerRequest } from "effect/http";

import { callerAuth, isPersonalOwner } from "../auth/caller.ts";
import {
  makeInMemoryOutboxStore,
  makeReminderDeliveryEngine,
} from "./reminder-delivery.ts";

const privateHeaders = {
  "cache-control": "no-store, private",
  "content-security-policy":
    "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "x-content-type-options": "nosniff",
};

const inboxPath = "/api/personal-reminders/inbox";
const reply = (body: unknown, status = 200) =>
  HttpServerResponse.jsonUnsafe(body, { headers: privateHeaders, status });

export const makePersonalReminderInboxRoutes = (
  engine: ReturnType<typeof makeReminderDeliveryEngine>
) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const auth = yield* callerAuth;
      const owner = yield* Config.String("CONSOLE_PERSONAL_OWNER").pipe(
        Config.withDefault("")
      );
      const enabled = yield* Config.Boolean(
        "CONSOLE_PERSONAL_REMINDERS_ENABLED"
      ).pipe(Config.withDefault(false));
      const optedOut = !enabled || !engine.optedIn;
      const owned = <R>(
        handle: Effect.Effect<HttpServerResponse.HttpServerResponse, never, R>
      ) =>
        Effect.fnUntraced(function* (
          request: HttpServerRequest.HttpServerRequest
        ) {
          if (!(yield* isPersonalOwner(auth, request.headers, owner))) {
            return HttpServerResponse.empty({
              headers: privateHeaders,
              status: 403,
            });
          }
          return yield* handle;
        });
      const acknowledge = (action: "receipt" | "read") =>
        owned(
          Effect.gen(function* () {
            if (optedOut) {
              return reply({ optedOut: true }, 409);
            }
            const { eventKey } = (yield* HttpRouter.RouteContext).params;
            if (eventKey === undefined) {
              return reply({ state: "not-found" }, 404);
            }
            const nowMs = yield* Clock.currentTimeMillis;
            const result =
              action === "receipt"
                ? engine.recordReceipt(eventKey, nowMs, "inbox")
                : engine.recordRead(eventKey, nowMs, "inbox");
            return result === null
              ? reply({ state: "not-found" }, 404)
              : reply(result);
          })
        );

      return HttpRouter.use(
        Effect.fnUntraced(function* (router) {
          yield* router.add(
            "GET",
            inboxPath,
            owned(
              Effect.sync(() =>
                reply({ items: optedOut ? [] : engine.listInbox(), optedOut })
              )
            )
          );
          yield* router.add(
            "POST",
            `${inboxPath}/:eventKey/receipt`,
            acknowledge("receipt"),
            {
              redactedParams: ["eventKey"],
            }
          );
          yield* router.add(
            "POST",
            `${inboxPath}/:eventKey/read`,
            acknowledge("read"),
            {
              redactedParams: ["eventKey"],
            }
          );
        })
      );
    })
  );

export const personalReminderInboxRoutes = Layer.unwrap(
  Effect.sync(() =>
    makePersonalReminderInboxRoutes(
      makeReminderDeliveryEngine({
        // The Console exposes the inbox only; there is no event source or live transport.
        policy: { maxPrimaryAttempts: 0, optedIn: true, receiptTimeoutMs: 0 },
        primary: () => "unknown",
        store: makeInMemoryOutboxStore(),
      })
    )
  )
);
