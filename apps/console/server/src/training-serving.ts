import { Context, Effect, Schema } from "effect";
import type { Redacted } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";

import { discardBody } from "./upstream-body.ts";

const Ready = Schema.Struct({
  model_version: Schema.String.check(Schema.isPattern(/^[\w][\w.-]{0,127}$/u)),
  ok: Schema.Literal(true),
});
const decodeReady = Schema.decodeUnknownEffect(Ready);

export class TrainingServingAdapter extends Context.Service<
  TrainingServingAdapter,
  ReturnType<typeof makeTrainingServingAdapter>
>()("console/TrainingServingAdapter") {}

const makeTrainingServingAdapter = (
  healthUrl: URL,
  release?: { readonly url: URL; readonly token: Redacted.Redacted<string> }
) => {
  const send = (request: HttpClientRequest.HttpClientRequest) =>
    HttpClient.execute(request).pipe(
      Effect.provide(FetchHttpClient.layer),
      Effect.provideService(FetchHttpClient.RequestInit, {
        cache: "no-store",
        redirect: "error",
      })
    );
  const readHealth = send(HttpClientRequest.get(healthUrl)).pipe(
    Effect.flatMap(
      Effect.fnUntraced(function* (response) {
        if (response.status !== 200) {
          yield* discardBody(response);
          return yield* Effect.fail("unhealthy" as const);
        }
        return yield* response.json;
      })
    ),
    Effect.flatMap(decodeReady),
    Effect.map(({ model_version }) => model_version),
    Effect.timeout("3500 millis"),
    Effect.orElseSucceed(() => null)
  );
  const switchModel = (
    expectedVersion: string,
    targetVersion: string,
    operationId: string
  ) =>
    release === undefined
      ? Effect.succeed("failed" as const)
      : send(
          HttpClientRequest.post(release.url).pipe(
            HttpClientRequest.bearerToken(release.token),
            HttpClientRequest.setHeaders({
              "idempotency-key": operationId,
            }),
            HttpClientRequest.bodyJsonUnsafe({ expectedVersion, targetVersion })
          )
        ).pipe(
          // The answer's body is never read, whatever the status.
          Effect.tap(discardBody),
          Effect.map((response) => {
            if (response.status === 409) {
              return "conflict" as const;
            }
            return response.status >= 200 && response.status < 300
              ? ("switched" as const)
              : ("failed" as const);
          }),
          Effect.timeout("3500 millis"),
          Effect.orElseSucceed(() => "failed" as const)
        );
  return { readHealth, releaseConfigured: release !== undefined, switchModel };
};

export const servingAdapter = makeTrainingServingAdapter;
