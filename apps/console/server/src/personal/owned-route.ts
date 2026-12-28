import { stat } from "node:fs/promises";
import path from "node:path";

import { ByteSize, Config, Effect, Option, Schema } from "effect";
import {
  HttpMiddleware,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";

import { callerAuth, isPersonalOwner } from "../auth/caller.ts";

const privateHeaders = {
  "cache-control": "no-store, private",
  pragma: "no-cache",
  vary: "cookie, authorization, tailscale-user-login",
};

const reply = (value: unknown, status: number) =>
  HttpServerResponse.jsonUnsafe(value, { headers: privateHeaders, status });

const reasons = {
  400: "A valid personal record request is required.",
  403: "Owner access and manual provenance are required.",
  404: "The personal record was not found.",
  409: "The request conflicts with the current personal record.",
  503: "The personal desk is unavailable.",
};
type ProblemStatus = keyof typeof reasons;

const problem = (status: ProblemStatus) =>
  reply(
    {
      reason: reasons[status],
      state: status === 403 || status === 503 ? "unavailable" : "invalid",
    },
    status
  );

const settings = Config.all({
  enabled: Config.Boolean("CONSOLE_PERSONAL_ENABLED").pipe(
    Config.withDefault(false)
  ),
  mode: Config.Literals(
    ["memory", "file"],
    "CONSOLE_PERSONAL_STORAGE_MODE"
  ).pipe(Config.withDefault("memory")),
  owner: Config.String("CONSOLE_PERSONAL_OWNER").pipe(Config.withDefault("")),
  path: Config.String("CONSOLE_PERSONAL_STORE_PATH").pipe(
    Config.withDefault("")
  ),
});

type Request = HttpServerRequest.HttpServerRequest;

const hasStoreDirectory = (file: string) =>
  Effect.tryPromise({
    catch: () => "unavailable" as const,
    try: () => stat(path.dirname(file)),
  }).pipe(
    Effect.match({
      onFailure: () => false,
      onSuccess: (parent) => parent.isDirectory(),
    })
  );

export const withPersonalStore = <Store, R>(
  feature: "tasks" | "tracker",
  makeStore: (
    owner: string,
    file: string | null
  ) => Effect.Effect<Store, never, R>
) =>
  Effect.gen(function* () {
    const configured = yield* Effect.option(settings);
    const auth = yield* Effect.option(callerAuth);
    const override = yield* Config.String(
      `CONSOLE_PERSONAL_${feature.toUpperCase()}_STORE_PATH`
    ).pipe(Config.withDefault(""), Effect.option);
    const options = Option.getOrUndefined(configured);
    const base = options?.path.trim() ? `${options.path}.${feature}.json` : "";
    const overridePath = Option.getOrElse(override, () => "");
    const filePath = overridePath.trim() ? overridePath : base;
    const file = options?.mode === "file" ? filePath : null;
    const runtime =
      options?.enabled &&
      Option.isSome(override) &&
      options.owner.trim() !== "" &&
      file !== ""
        ? {
            file,
            owner: options.owner,
            store: yield* makeStore(options.owner, file),
          }
        : null;

    return <A, Tag extends string, Env>(
      handle: (
        store: Store,
        owner: string,
        request: Request
      ) => Effect.Effect<A, { readonly _tag: Tag }, Env>,
      statuses: Readonly<Record<NoInfer<Tag>, ProblemStatus>>,
      success = 200
    ) =>
      (request: Request) =>
        Effect.gen(function* () {
          if (runtime === null) {
            return problem(503);
          }
          if (
            Option.isNone(auth) ||
            !(yield* isPersonalOwner(
              auth.value,
              request.headers,
              runtime.owner
            ))
          ) {
            return problem(403);
          }
          if (
            runtime.file !== null &&
            !(yield* hasStoreDirectory(runtime.file))
          ) {
            return problem(503);
          }
          return yield* handle(runtime.store, runtime.owner, request).pipe(
            Effect.match({
              onFailure: (error) => problem(statuses[error._tag]),
              onSuccess: (value) => reply(value, success),
            })
          );
        }).pipe(
          Effect.catchDefect(() => Effect.succeed(problem(503))),
          HttpMiddleware.withLoggerDisabled
        );
  });

const readBody = <S extends Schema.Decoder<unknown>>(
  request: Request,
  schema: S
) =>
  request.json.pipe(
    Effect.provideService(
      HttpServerRequest.MaxBodySize,
      ByteSize.kibibytes(16)
    ),
    Effect.flatMap(
      Schema.decodeUnknownEffect(schema, { onExcessProperty: "error" })
    ),
    Effect.mapError(() => ({ _tag: "InvalidBody" as const }))
  );

export const personalWrite =
  <S extends Schema.Decoder<unknown>>(schema: S) =>
  <A, E, R, Store>(
    mutate: (
      store: Store,
      owner: string,
      input: S["Type"]
    ) => Effect.Effect<A, E, R>
  ) =>
  (store: Store, owner: string, request: Request) =>
    readBody(request, schema).pipe(
      Effect.flatMap((input) => mutate(store, owner, input))
    );

export const personalItem =
  <A, E, R, Store>(
    handle: (
      store: Store,
      owner: string,
      id: string,
      request: Request
    ) => Effect.Effect<A, E, R>
  ) =>
  (store: Store, owner: string, request: Request) =>
    Effect.gen(function* () {
      const { id } = yield* HttpRouter.params;
      if (!id) {
        return yield* Effect.fail({ _tag: "InvalidBody" as const });
      }
      return yield* handle(store, owner, id, request);
    });

export const personalItemWrite =
  <S extends Schema.Decoder<unknown>>(schema: S) =>
  <A, E, R, Store>(
    mutate: (
      store: Store,
      owner: string,
      id: string,
      input: S["Type"]
    ) => Effect.Effect<A, E, R>
  ) =>
    personalItem((store: Store, owner, id, request) =>
      readBody(request, schema).pipe(
        Effect.flatMap((input) => mutate(store, owner, id, input))
      )
    );
