import type { PersonalDeskResponse, PersonalItem } from "@homelab/api/personal";
import {
  CreatePersonalItemRequest,
  UpdatePersonalItemRequest,
  personalApi,
} from "@homelab/api/personal";
import {
  ByteSize,
  Clock,
  Config,
  DateTime,
  Effect,
  Layer,
  Option,
} from "effect";
import {
  HttpMiddleware,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";

import { callerAuth, isPersonalOwner } from "../auth/caller.ts";
import {
  ephemeralPersonalStore,
  isolatedFilePersonalStore,
} from "./personal-store.ts";
import type { PersonalStore, PersonalStoreError } from "./personal-store.ts";
import {
  decodePersonalItemRequest,
  guardPersonalSourceBoundary,
} from "./source-boundary.ts";

const config = Config.all({
  enabled: Config.Boolean("CONSOLE_PERSONAL_ENABLED").pipe(
    Config.withDefault(false)
  ),
  owner: Config.String("CONSOLE_PERSONAL_OWNER").pipe(Config.withDefault("")),
  staleAfterHours: Config.Number("CONSOLE_PERSONAL_STALE_HOURS").pipe(
    Config.withDefault(168)
  ),
  storageMode: Config.Literals(
    ["memory", "file"],
    "CONSOLE_PERSONAL_STORAGE_MODE"
  ).pipe(Config.withDefault("memory")),
  storePath: Config.String("CONSOLE_PERSONAL_STORE_PATH").pipe(
    Config.withDefault("")
  ),
});

const makeStore = ({
  storageMode,
  storePath,
}: {
  readonly storageMode: "memory" | "file";
  readonly storePath: string;
}) =>
  storageMode === "file"
    ? isolatedFilePersonalStore(storePath)
    : ephemeralPersonalStore;

const privateHeaders = {
  "cache-control": "no-store, private",
  pragma: "no-cache",
  vary: "cookie, authorization, tailscale-user-login",
};

const reply = (value: unknown, status = 200) =>
  HttpServerResponse.jsonUnsafe(value, { headers: privateHeaders, status });

const issue = (
  state: "invalid" | "unavailable",
  reason: string,
  status: number
) => reply({ reason, state }, status);

const badItem = (reason: string) => issue("invalid", reason, 400);
const unavailableReason = "The personal desk is unavailable.";
const invalidStoreReason = "The personal desk store is invalid.";

const readBody = (request: HttpServerRequest.HttpServerRequest) =>
  request.json.pipe(
    Effect.provideService(
      HttpServerRequest.MaxBodySize,
      ByteSize.kibibytes(16)
    ),
    Effect.option
  );

const desk = (
  store: PersonalStore,
  now: number,
  staleAfterHours: number,
  items: readonly PersonalItem[],
  failure?: PersonalStoreError["state"]
) => {
  let lastUpdatedAt: string | null = null;
  for (const item of items) {
    if (lastUpdatedAt === null || item.updatedAt > lastUpdatedAt) {
      lastUpdatedAt = item.updatedAt;
    }
  }
  const stale =
    lastUpdatedAt !== null &&
    Option.exists(
      DateTime.make(lastUpdatedAt),
      (last) => now - DateTime.toEpochMillis(last) > staleAfterHours * 3_600_000
    );
  const populated = stale ? "stale" : "ready";
  const response: PersonalDeskResponse = {
    asOf: DateTime.formatIso(DateTime.makeUnsafe(now)),
    items,
    lastUpdatedAt,
    lifetime: store.lifetime,
    lifetimeNotice: store.lifetimeNotice,
    staleAfterHours,
    state: failure ?? (items.length === 0 ? "blank" : populated),
    ...(failure
      ? {
          reason:
            failure === "invalid" ? invalidStoreReason : unavailableReason,
        }
      : {}),
  };
  const status = { invalid: 422, unavailable: 503 };
  return reply(response, failure ? status[failure] : 200);
};

const mutationError = (failure: PersonalStoreError) =>
  failure.state === "invalid"
    ? issue("invalid", invalidStoreReason, 422)
    : issue("unavailable", unavailableReason, 503);

const nowIso = Clock.currentTimeMillis.pipe(
  Effect.map((now) => DateTime.formatIso(DateTime.makeUnsafe(now)))
);

const create = Effect.fnUntraced(function* (
  store: PersonalStore,
  request: HttpServerRequest.HttpServerRequest
) {
  const body = yield* readBody(request);
  if (Option.isNone(body)) {
    return badItem("A valid JSON item is required.");
  }
  const guarded = guardPersonalSourceBoundary(body.value, {
    store: () =>
      decodePersonalItemRequest(CreatePersonalItemRequest, body.value),
  });
  if (!guarded.ok) {
    return badItem(guarded.message);
  }
  const input = guarded.value;
  if (!input.ok) {
    return badItem(input.message);
  }
  return yield* store.create(input.value, yield* nowIso).pipe(
    Effect.match({
      onFailure: mutationError,
      onSuccess: (item) => reply(item, 201),
    })
  );
});

const update = Effect.fnUntraced(function* (
  store: PersonalStore,
  request: HttpServerRequest.HttpServerRequest
) {
  const { id } = yield* HttpRouter.params;
  const body = yield* readBody(request);
  if (!id || Option.isNone(body)) {
    return badItem("A valid JSON item update is required.");
  }
  // This route can only update already-admitted manual records.
  const guarded = guardPersonalSourceBoundary("manual", {
    store: () =>
      decodePersonalItemRequest(UpdatePersonalItemRequest, body.value),
  });
  if (!guarded.ok) {
    return badItem(guarded.message);
  }
  const input = guarded.value;
  if (!input.ok) {
    return badItem(input.message);
  }
  if (Object.keys(input.value).length === 0) {
    return badItem("At least one item field is required.");
  }
  return yield* store.update(id, input.value, yield* nowIso).pipe(
    Effect.match({
      onFailure: mutationError,
      onSuccess: (item) =>
        item
          ? reply(item)
          : issue("invalid", "The personal item was not found.", 404),
    })
  );
});

export const personalRoutes = (storeOverride?: PersonalStore) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const settings = yield* Effect.option(config);
      const auth = yield* Effect.option(callerAuth);
      const configured =
        Option.isSome(settings) &&
        settings.value.enabled &&
        settings.value.owner.trim() !== "" &&
        Number.isFinite(settings.value.staleAfterHours) &&
        settings.value.staleAfterHours >= 0;
      const runtime = configured
        ? {
            settings: settings.value,
            store: storeOverride ?? (yield* makeStore(settings.value)),
          }
        : null;

      const owned =
        <R>(
          handle: (
            store: PersonalStore,
            request: HttpServerRequest.HttpServerRequest,
            staleAfterHours: number
          ) => Effect.Effect<HttpServerResponse.HttpServerResponse, never, R>
        ) =>
        (request: HttpServerRequest.HttpServerRequest) =>
          Effect.gen(function* () {
            if (runtime === null) {
              return issue(
                "unavailable",
                "Personal Console is disabled or not configured.",
                503
              );
            }
            if (
              Option.isNone(auth) ||
              !(yield* isPersonalOwner(
                auth.value,
                request.headers,
                runtime.settings.owner
              ))
            ) {
              return issue("unavailable", "Owner access required.", 403);
            }
            return yield* handle(
              runtime.store,
              request,
              runtime.settings.staleAfterHours
            );
          }).pipe(
            Effect.catchDefect(() =>
              Effect.succeed(issue("unavailable", unavailableReason, 503))
            ),
            HttpMiddleware.withLoggerDisabled
          );

      return HttpRouter.use(
        Effect.fnUntraced(function* (router) {
          yield* router.add(
            "GET",
            personalApi.desk,
            owned((store, _request, staleAfterHours) =>
              Effect.gen(function* () {
                const now = yield* Clock.currentTimeMillis;
                return yield* store.list().pipe(
                  Effect.match({
                    onFailure: (error) =>
                      desk(store, now, staleAfterHours, [], error.state),
                    onSuccess: (items) =>
                      desk(store, now, staleAfterHours, items),
                  })
                );
              })
            )
          );
          yield* router.add("POST", personalApi.items, owned(create));
          yield* router.add("PATCH", personalApi.item, owned(update));
        })
      );
    })
  );
