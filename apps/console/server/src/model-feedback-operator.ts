import { ActionRpcs, ModelFeedbackRpcs } from "@homelab/api/actions";
import type { ModelFeedbackRecord } from "@homelab/api/actions";
import type { FeedbackResult } from "@homelab/api/models";
import { Config, Context, Effect, FileSystem, Layer } from "effect";
import type { Duration, Scope } from "effect";
import type { Headers } from "effect/http";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { RpcClient, RpcSerialization } from "effect/rpc";

import { callerAuth, tailnetCallerFrom } from "./auth/caller.ts";

export class ModelFeedbackOperator extends Context.Service<
  ModelFeedbackOperator,
  {
    readonly isOperator: (headers: Headers.Headers) => Effect.Effect<boolean>;
    readonly enabled: boolean;
    readonly save: (
      headers: Headers.Headers,
      entry: ModelFeedbackRecord
    ) => Effect.Effect<typeof FeedbackResult.Type>;
  }
>()("console/ModelFeedbackOperator") {}

export const ModelFeedbackOperatorLive = Layer.effect(
  ModelFeedbackOperator,
  Effect.gen(function* () {
    const auth = yield* callerAuth;
    const fs = yield* FileSystem.FileSystem;
    const endpoint = yield* Config.option(
      Config.String("CONSOLE_ACTION_EXECUTOR")
    );
    const call = Effect.fnUntraced(
      function* <A, E>(
        headers: Headers.Headers,
        suffix: string,
        request: Effect.Effect<A, E, RpcClient.Protocol | Scope.Scope>,
        timeout: Duration.Input
      ) {
        const login = headers["tailscale-user-login"];
        if (endpoint._tag === "None" || !login) {
          return null;
        }
        yield* tailnetCallerFrom(auth, headers).pipe(
          Effect.provideService(FileSystem.FileSystem, fs)
        );
        return yield* request.pipe(
          Effect.scoped,
          Effect.provide(
            RpcClient.layerProtocolHttp({
              transformClient: HttpClient.mapRequest(
                HttpClientRequest.setHeaders({
                  "sec-fetch-site": "same-origin",
                  "tailscale-user-login": login,
                })
              ),
              url: endpoint.value.replace(/\/$/u, "") + suffix,
            }).pipe(
              Layer.provide(
                Layer.merge(RpcSerialization.layerJson, FetchHttpClient.layer)
              )
            )
          ),
          Effect.provideService(FetchHttpClient.RequestInit, {
            redirect: "error",
          }),
          Effect.timeout(timeout),
          Effect.interruptible
        );
      },
      Effect.orElseSucceed(() => null)
    );
    return {
      enabled: endpoint._tag === "Some",
      isOperator: (headers) =>
        call(
          headers,
          "",
          Effect.gen(function* () {
            const client = yield* RpcClient.make(ActionRpcs, {
              disableTracing: true,
            });
            return yield* client.CanExecuteActions();
          }),
          "3 seconds"
        ).pipe(Effect.map((allowed) => allowed === true)),
      save: (headers, entry) =>
        call(
          headers,
          "/model-feedback",
          Effect.gen(function* () {
            const client = yield* RpcClient.make(ModelFeedbackRpcs, {
              disableTracing: true,
            });
            return yield* client
              .StoreEmailFeedback(entry)
              .pipe(
                Effect.catch((error) =>
                  Effect.succeed(
                    "code" in error && error.code === "forbidden"
                      ? ("forbidden" as const)
                      : null
                  )
                )
              );
          }),
          "30 seconds"
        ).pipe(Effect.map((result) => result ?? "unreachable")),
    };
  })
);
