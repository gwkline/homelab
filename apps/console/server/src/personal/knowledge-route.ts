import { createSyntheticPersonalIndex } from "@homelab/domain/personal-knowledge";
import { ByteSize, Clock, Config, Effect, Layer, Option, Schema } from "effect";
import { constVoid } from "effect/Function";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import { callerAuth, isPersonalOwner } from "../auth/caller.ts";

const headers = {
  "cache-control": "no-store, private",
  "content-security-policy":
    "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "x-content-type-options": "nosniff",
};
const reply = (body: unknown, status = 200) =>
  HttpServerResponse.jsonUnsafe(body, { headers, status });

const SearchBody = Schema.Struct({ query: Schema.String });
const readQuery = (request: HttpServerRequest.HttpServerRequest) =>
  request.json.pipe(
    Effect.provideService(
      HttpServerRequest.MaxBodySize,
      ByteSize.kibibytes(16)
    ),
    Effect.flatMap(Schema.decodeUnknownEffect(SearchBody)),
    Effect.map(({ query }) => query.trim()),
    Effect.filterOrFail(
      (query) => query !== "",
      () => null
    ),
    Effect.option
  );

const ownerConfig = Config.String("CONSOLE_PERSONAL_OWNER").pipe(
  Config.withDefault("")
);
const optedOutStatus = {
  lagMs: null,
  lastVerifiedSyncAt: null,
  optedOut: true,
  status: "unavailable",
};

export const makePersonalKnowledgeRoutes = (
  index: ReturnType<typeof createSyntheticPersonalIndex>,
  eligibility: unknown
) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const auth = yield* callerAuth;
      const owner = yield* ownerConfig;
      const enabled = yield* Config.Boolean(
        "CONSOLE_PERSONAL_KNOWLEDGE_ENABLED"
      ).pipe(Config.withDefault(false));
      const owned = (
        handle: (
          request: HttpServerRequest.HttpServerRequest
        ) => Effect.Effect<HttpServerResponse.HttpServerResponse>
      ) =>
        Effect.fnUntraced(function* (
          request: HttpServerRequest.HttpServerRequest
        ) {
          if (!(yield* isPersonalOwner(auth, request.headers, owner))) {
            return HttpServerResponse.empty({ headers, status: 403 });
          }
          return yield* handle(request);
        });

      return HttpRouter.use(
        Effect.fnUntraced(function* (router) {
          yield* router.add(
            "GET",
            "/api/personal/knowledge/status",
            owned(() =>
              Effect.sync(() => {
                if (!enabled) {
                  return reply(optedOutStatus);
                }
                const { lagMs, lastVerifiedSyncAt, status } = index.search(
                  eligibility,
                  ""
                );
                return reply({
                  lagMs,
                  lastVerifiedSyncAt,
                  optedOut: false,
                  status,
                });
              })
            )
          );
          yield* router.add(
            "POST",
            "/api/personal/knowledge/search",
            owned(
              Effect.fnUntraced(function* (
                request: HttpServerRequest.HttpServerRequest
              ) {
                if (!enabled) {
                  return reply({ optedOut: true }, 409);
                }
                const query = yield* readQuery(request);
                return Option.isNone(query)
                  ? reply({ state: "invalid" }, 400)
                  : reply(index.search(eligibility, query.value));
              })
            )
          );
        })
      );
    })
  );

export const personalKnowledgeRoutes = Layer.unwrap(
  Effect.gen(function* () {
    const clock = yield* Clock.Clock;
    const ownerId = yield* ownerConfig;
    const sourceId = "console-synthetic";
    const eligibility = { ownerId, scope: "manual", sourceId };
    const index = createSyntheticPersonalIndex({
      logger: { info: constVoid, warn: constVoid },
      now: () => clock.currentTimeMillisUnsafe(),
      ownerId,
      sourceId,
      staleThresholdMs: 0,
    });
    return makePersonalKnowledgeRoutes(index, eligibility);
  })
);
