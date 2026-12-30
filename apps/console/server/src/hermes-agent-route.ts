import {
  agentPath,
  HistoryRequest,
  SendRequest,
} from "@homelab/api/hermes-agent";
import { ByteSize, Config, Effect, Layer, Schema } from "effect";
import {
  HttpMiddleware,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";

import { callerAuth, isPersonalOwner } from "./auth/caller.ts";
import type { makeAgentFixture } from "./hermes-agent-fixture.ts";

const headers = {
  "cache-control": "no-store, private",
  pragma: "no-cache",
  vary: "cookie, authorization, tailscale-user-login",
};

const response = (value: unknown) =>
  typeof value === "number"
    ? HttpServerResponse.empty({ headers, status: value })
    : HttpServerResponse.jsonUnsafe(value, { headers });

type Request = HttpServerRequest.HttpServerRequest;

const read =
  <S extends Schema.Decoder<unknown>>(
    schema: S,
    run: (input: S["Type"]) => unknown
  ) =>
  (request: Request) =>
    request.json.pipe(
      Effect.provideService(
        HttpServerRequest.MaxBodySize,
        ByteSize.kibibytes(16)
      ),
      Effect.flatMap(
        Schema.decodeUnknownEffect(schema, { onExcessProperty: "error" })
      ),
      Effect.match({ onFailure: () => 400, onSuccess: run })
    );

export const hermesAgentRoutes = (
  adapter?: ReturnType<typeof makeAgentFixture>
) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const enabled = yield* Config.Boolean(
        "CONSOLE_HERMES_AGENTS_ENABLED"
      ).pipe(Effect.orElseSucceed(() => false));
      const owner = yield* Config.String("CONSOLE_HERMES_AGENTS_OWNER").pipe(
        Effect.orElseSucceed(() => "")
      );
      const auth = yield* Effect.orElseSucceed(callerAuth, () => null);
      const available = enabled && owner.trim() !== "" && adapter !== undefined;

      const owned =
        (
          run: (request: Request) => Effect.Effect<unknown>,
          disabled: unknown
        ) =>
        (request: Request) =>
          Effect.gen(function* () {
            if (!available) {
              return response(disabled);
            }
            if (
              !auth ||
              !(yield* isPersonalOwner(auth, request.headers, owner))
            ) {
              return response(403);
            }
            return response(yield* run(request));
          }).pipe(
            Effect.catchDefect(() => Effect.succeed(response(503))),
            Effect.withTracerEnabled(false),
            HttpMiddleware.withLoggerDisabled
          );

      return HttpRouter.use(
        Effect.fnUntraced(function* (router) {
          yield* router.add(
            "GET",
            `${agentPath}/profiles`,
            owned(() => Effect.sync(() => adapter?.profiles() ?? []), [])
          );
          yield* router.add(
            "POST",
            `${agentPath}/history`,
            owned(
              read(HistoryRequest, (input) => adapter?.history(input)),
              503
            )
          );
          yield* router.add(
            "POST",
            `${agentPath}/send`,
            owned(
              read(SendRequest, (input) =>
                input.text.trim() ? adapter?.send(input) : 400
              ),
              503
            )
          );
        })
      );
    })
  );
