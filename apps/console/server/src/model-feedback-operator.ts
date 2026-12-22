import { ActionRpcs } from "@homelab/api/actions";
import { Config, Context, Effect, Layer } from "effect";
import type { Headers } from "effect/http";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { RpcClient, RpcSerialization } from "effect/rpc";

import { callerAuth, tailnetCallerFrom } from "./auth/caller.ts";

export class ModelFeedbackOperator extends Context.Service<
  ModelFeedbackOperator,
  (headers: Headers.Headers) => Effect.Effect<boolean>
>()("console/ModelFeedbackOperator") {}

export const ModelFeedbackOperatorLive = Layer.effect(
  ModelFeedbackOperator,
  Effect.gen(function* () {
    const auth = yield* callerAuth;
    const endpoint = yield* Config.option(
      Config.String("CONSOLE_ACTION_EXECUTOR")
    );
    return Effect.fnUntraced(
      function* (headers) {
        const login = headers["tailscale-user-login"];
        if (endpoint._tag === "None" || !login) {
          return false;
        }
        yield* tailnetCallerFrom(auth, headers);
        return yield* Effect.gen(function* () {
          const client = yield* RpcClient.make(ActionRpcs, {
            disableTracing: true,
          });
          return yield* client.CanExecuteActions();
        }).pipe(
          Effect.scoped,
          Effect.provide(
            RpcClient.layerProtocolHttp({
              transformClient: HttpClient.mapRequest(
                HttpClientRequest.setHeaders({
                  "sec-fetch-site": "same-origin",
                  "tailscale-user-login": login,
                })
              ),
              url: endpoint.value,
            })
          ),
          Effect.provide(RpcSerialization.layerJson),
          Effect.provide(FetchHttpClient.layer),
          Effect.provideService(FetchHttpClient.RequestInit, {
            redirect: "error",
          }),
          Effect.timeout("3 seconds")
        );
      },
      Effect.orElseSucceed(() => false)
    );
  })
);
