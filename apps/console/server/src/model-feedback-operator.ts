import { ActionRpcs, FeedbackAuditRpcs } from "@homelab/api/actions";
import type { FeedbackAuditRecord } from "@homelab/api/actions";
import { Config, Context, Effect, Layer } from "effect";
import type { Scope } from "effect";
import type { Headers } from "effect/http";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { RpcClient, RpcSerialization } from "effect/rpc";

import { callerAuth, tailnetCallerFrom } from "./auth/caller.ts";

export class ModelFeedbackOperator extends Context.Service<
  ModelFeedbackOperator,
  {
    readonly isOperator: (headers: Headers.Headers) => Effect.Effect<boolean>;
    readonly audit: (
      headers: Headers.Headers,
      entry: FeedbackAuditRecord
    ) => Effect.Effect<boolean>;
  }
>()("console/ModelFeedbackOperator") {}

export const ModelFeedbackOperatorLive = Layer.effect(
  ModelFeedbackOperator,
  Effect.gen(function* () {
    const auth = yield* callerAuth;
    const endpoint = yield* Config.option(
      Config.String("CONSOLE_ACTION_EXECUTOR")
    );
    const call = Effect.fnUntraced(
      function* <A, E>(
        headers: Headers.Headers,
        suffix: string,
        request: Effect.Effect<A, E, RpcClient.Protocol | Scope.Scope>
      ) {
        const login = headers["tailscale-user-login"];
        if (endpoint._tag === "None" || !login) {
          return null;
        }
        yield* tailnetCallerFrom(auth, headers);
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
          Effect.timeout("3 seconds"),
          Effect.interruptible
        );
      },
      Effect.orElseSucceed(() => null)
    );
    return {
      audit: (headers, entry) =>
        call(
          headers,
          "/feedback-audit",
          Effect.gen(function* () {
            const client = yield* RpcClient.make(FeedbackAuditRpcs, {
              disableTracing: true,
            });
            return yield* client.RecordEmailFeedback(entry);
          })
        ).pipe(Effect.map((recorded) => recorded === true)),
      isOperator: (headers) =>
        call(
          headers,
          "",
          Effect.gen(function* () {
            const client = yield* RpcClient.make(ActionRpcs, {
              disableTracing: true,
            });
            return yield* client.CanExecuteActions();
          })
        ).pipe(Effect.map((allowed) => allowed === true)),
    };
  })
);
