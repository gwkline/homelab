// The one place that holds the Immich API key and talks to Immich.
import { Config, Context, Effect, Layer, Redacted, Stream } from "effect";
import type { Schema } from "effect";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  HttpClientResponse,
} from "effect/http";

import { Me } from "./immich-decode.ts";
import { ImmichFailure } from "./immich-failure.ts";

export interface ImmichConnection {
  readonly apiKey: Redacted.Redacted;
  readonly baseUrl: string;
  readonly client: HttpClient.HttpClient;
}

// null means no Immich is configured.
export class ImmichUpstream extends Context.Service<
  ImmichUpstream,
  ImmichConnection | null
>()("console/ImmichUpstream") {}

const httpUrl = /^https?:\/\/[^?#]+$/u;

export const ImmichLive = Layer.effect(
  ImmichUpstream,
  Effect.gen(function* () {
    const url = yield* Config.String("CONSOLE_IMMICH_URL").pipe(
      Config.withDefault("")
    );
    const apiKey = yield* Config.Redacted("CONSOLE_IMMICH_API_KEY").pipe(
      Config.withDefault(Redacted.make(""))
    );
    if (!httpUrl.test(url) || Redacted.value(apiKey) === "") {
      return null;
    }
    const client = yield* HttpClient.HttpClient;
    return { apiKey, baseUrl: url.replace(/\/+$/u, ""), client };
  })
).pipe(
  Layer.provide(FetchHttpClient.layer),
  // A redirect would carry the API key to wherever it points.
  Layer.provide(
    Layer.succeed(FetchHttpClient.RequestInit, { redirect: "error" })
  )
);

const failureOf = (status: number) => {
  if (status === 401 || status === 403) {
    return "rejected" as const;
  }
  return status === 400 || status === 404
    ? ("not-found" as const)
    : ("unreachable" as const);
};

// Answers once the response headers arrive, so media can stream for as long
// as it needs.
export const send = (
  immich: ImmichConnection,
  request: HttpClientRequest.HttpClientRequest
) =>
  immich.client
    .execute(
      request.pipe(
        HttpClientRequest.prependUrl(`${immich.baseUrl}/api`),
        HttpClientRequest.setHeader("x-api-key", Redacted.value(immich.apiKey))
      )
    )
    .pipe(
      Effect.timeout("10 seconds"),
      Effect.mapError(() => new ImmichFailure({ state: "unreachable" })),
      // Opening the unread body of a refused answer and closing it at once
      // aborts the request, so its connection comes back now.
      Effect.filterOrElse(
        (response) => response.status >= 200 && response.status < 300,
        (response) =>
          Effect.scoped(Stream.toPull(response.stream)).pipe(
            Effect.andThen(
              Effect.fail(
                new ImmichFailure({ state: failureOf(response.status) })
              )
            )
          )
      )
    );

export const readJson = <S extends Schema.Top>(
  immich: ImmichConnection,
  request: HttpClientRequest.HttpClientRequest,
  schema: S
) =>
  send(immich, request).pipe(
    Effect.flatMap((response) =>
      HttpClientResponse.schemaBodyJson(schema)(response).pipe(
        Effect.timeout("10 seconds"),
        Effect.mapError(() => new ImmichFailure({ state: "unreachable" }))
      )
    )
  );

// Null when the key lacks `user.read`: ownership is then unknown, and Immich
// itself still refuses a change to someone else's photo.
export const me = (immich: ImmichConnection) =>
  readJson(immich, HttpClientRequest.get("/users/me"), Me).pipe(
    Effect.catchIf(
      (failure) => failure.state === "rejected",
      () => Effect.succeed(null)
    )
  );
